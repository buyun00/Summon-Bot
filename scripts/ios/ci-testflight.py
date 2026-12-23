"""Distribute each upload internally, or submit the latest internal build once a day."""
import argparse
from datetime import datetime
import json
import os
import pathlib
import plistlib
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo


class AppleAPI:
    def __call__(self, path, body=None, *, method=None, allow_missing=False):
        import jwt
        now = int(time.time())
        token = jwt.encode(dict(iss=os.environ['ASC_ISSUER_ID'], iat=now, exp=now + 600,
                                aud='appstoreconnect-v1'), os.environ['ASC_PRIVATE_KEY'],
                           algorithm='ES256', headers={'kid': os.environ['ASC_KEY_ID'], 'typ': 'JWT'})
        url = urllib.parse.urljoin('https://api.appstoreconnect.apple.com/', path)
        if urllib.parse.urlsplit(url).netloc != 'api.appstoreconnect.apple.com' or not url.startswith('https://'):
            raise RuntimeError('Unexpected App Store Connect pagination URL')
        request = urllib.request.Request(url,
            data=json.dumps(body).encode() if body is not None else None,
            method=method or ('POST' if body is not None else 'GET'),
            headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as error:
            if allow_missing and error.code == 404:
                return {}
            if error.code == 429 or error.code >= 500:
                raise ConnectionError(f'Apple temporarily unavailable (HTTP {error.code})') from None
            detail = ''
            try:
                payload = json.loads(error.read() or b'{}')
                first = (payload.get('errors') or [{}])[0]
                detail = ' — ' + ': '.join(x for x in (first.get('code'), first.get('detail')) if x) if first else ''
            except Exception:
                detail = ''
            raise RuntimeError(f'Apple API HTTP {error.code} for {path.split("?")[0]}{detail}') from None
        except (urllib.error.URLError, TimeoutError):
            raise ConnectionError('Apple API connection failed') from None


def query(path, **params):
    return path + '?' + urllib.parse.urlencode(params)


def relationship_id(resource, name):
    relationships = resource.get('relationships') or {}
    relationship = relationships.get(name) or {}
    return (relationship.get('data') or {}).get('id')


def pages(api, path):
    while path:
        response = api(path)
        yield response
        path = (response.get('links') or {}).get('next')


def records(api, path):
    for page in pages(api, path):
        yield from page.get('data', [])


def check_build(api, app_id, group, version, build_number):
    path = query('/v1/builds', **{'filter[app]': app_id, 'filter[version]': build_number,
                                'include': 'preReleaseVersion,buildBetaDetail', 'limit': 100})
    builds = []
    for response in pages(api, path):
        included = {(x['type'], x['id']): x for x in (response.get('included') or [])}
        for build in response.get('data', []):
            release_id = relationship_id(build, 'preReleaseVersion')
            release = included.get(('preReleaseVersions', release_id), {})
            if release.get('attributes', {}).get('version') == version and build['attributes']['version'] == build_number:
                detail = included.get(('buildBetaDetails', relationship_id(build, 'buildBetaDetail')))
                builds.append((build, detail))
    if not builds:
        return 'Waiting for Apple to register the uploaded build', None
    if len(builds) != 1:
        raise RuntimeError('More than one matching build; refusing ambiguous distribution')
    build, detail = builds[0]
    attrs = build['attributes']
    state = attrs['processingState']
    if state in ('FAILED', 'INVALID') or attrs.get('expired'):
        raise RuntimeError('Apple rejected or expired this build: ' + state)
    if state != 'VALID':
        return 'Apple processing: ' + state, None
    if not detail:
        path = '/v1/builds/' + urllib.parse.quote(build['id'], safe='') + '/buildBetaDetail'
        detail = api(path, allow_missing=True).get('data')
    beta = ((detail or {}).get('attributes') or {}).get('internalBuildState')
    if not beta:
        return 'Waiting for Apple to report this build’s internal beta state', None
    if beta == 'MISSING_EXPORT_COMPLIANCE':
        raise RuntimeError('Apple requires export compliance information')
    if beta not in ('READY_FOR_BETA_TESTING', 'IN_BETA_TESTING'):
        return 'Internal testing state: ' + str(beta), None
    group_id = group['id']
    members = records(api, '/v1/betaGroups/' + group_id + '/relationships/builds?limit=200')
    linked = any(item['id'] == build['id'] for item in members)
    if not linked:
        if group['attributes'].get('hasAccessToAllBuilds'):
            return 'Waiting for automatic internal group distribution', None
        api('/v1/betaGroups/' + group_id + '/relationships/builds',
            {'data': [{'type': 'builds', 'id': build['id']}]})
        return 'Added to internal group; waiting for read-back', None
    if beta != 'IN_BETA_TESTING':
        return 'Group linked; waiting for internal testing activation', None
    return 'Available in internal TestFlight', build['id']


def ensure_whats_new(api, build_id, version, build_number):
    whats_new = (os.environ.get('TESTFLIGHT_WHATS_NEW') or '').strip() or (
        f'Summon Bot {version} ({build_number}) 测试版本更新。'
    )
    quoted = urllib.parse.quote(build_id, safe='')
    existing = list(records(api, '/v1/builds/' + quoted + '/betaBuildLocalizations?limit=50'))
    target = next((loc for loc in existing if (loc.get('attributes') or {}).get('locale') == 'zh-Hans'), None)
    if target is None and existing:
        target = existing[0]
    if target is not None:
        if not ((target.get('attributes') or {}).get('whatsNew') or '').strip():
            api('/v1/betaBuildLocalizations/' + urllib.parse.quote(target['id'], safe=''), {
                'data': {
                    'type': 'betaBuildLocalizations',
                    'id': target['id'],
                    'attributes': {'whatsNew': whats_new},
                }
            }, method='PATCH')
        return
    api('/v1/betaBuildLocalizations', {
        'data': {
            'type': 'betaBuildLocalizations',
            'attributes': {'locale': 'zh-Hans', 'whatsNew': whats_new},
            'relationships': {'build': {'data': {'type': 'builds', 'id': build_id}}},
        }
    })


def distribute_external(api, build_id, group, version, build_number):
    group_name = group['attributes']['name']
    group_id = group['id']
    quoted_build = urllib.parse.quote(build_id, safe='')
    ensure_whats_new(api, build_id, version, build_number)
    members = records(api, '/v1/betaGroups/' + urllib.parse.quote(group_id, safe='') + '/relationships/builds?limit=200')
    if not any(item['id'] == build_id for item in members):
        api('/v1/betaGroups/' + urllib.parse.quote(group_id, safe='') + '/relationships/builds',
            {'data': [{'type': 'builds', 'id': build_id}]})

    detail = api('/v1/builds/' + quoted_build + '/buildBetaDetail')['data']
    ext_state = detail['attributes']['externalBuildState']
    if ext_state == 'READY_FOR_BETA_SUBMISSION':
        submission = api('/v1/betaAppReviewSubmissions', {
            'data': {
                'type': 'betaAppReviewSubmissions',
                'relationships': {'build': {'data': {'type': 'builds', 'id': build_id}}},
            }
        })['data']
        ext_state = submission['attributes']['betaReviewState']

    return f'External TestFlight group {group_name}: {ext_state}.'


def daily_external(api, app_id, internal, groups):
    name = (os.environ.get('TESTFLIGHT_EXTERNAL_GROUP') or '').strip() or 'Alpha Test'
    if name.lower() in ('none', 'off', 'false', '-'):
        return 'External TestFlight distribution disabled.'
    external = [g for g in groups if g['attributes']['name'] == name and not g['attributes']['isInternalGroup']]
    if len(external) != 1:
        raise RuntimeError('Expected one external TestFlight group named ' + name)

    zone = ZoneInfo('Asia/Shanghai')
    today = datetime.now(zone).date()
    members = {item['id'] for item in records(api, '/v1/betaGroups/' + internal['id'] + '/relationships/builds?limit=200')}
    path = query('/v1/builds', **{
        'filter[app]': app_id, 'filter[preReleaseVersion.platform]': 'IOS',
        'include': 'preReleaseVersion,betaAppReviewSubmission', 'limit': 200,
    })
    candidates = []
    for page in pages(api, path):
        included = {(item['type'], item['id']): item['attributes'] for item in page.get('included', [])}
        # Count successful submissions even if the build has since expired or left the group.
        for (kind, _), attrs in included.items():
            if kind == 'betaAppReviewSubmissions' and attrs.get('submittedDate'):
                submitted = datetime.fromisoformat(attrs['submittedDate'].replace('Z', '+00:00'))
                if submitted.astimezone(zone).date() == today:
                    return f'TestFlight review already submitted on {today} (Asia/Shanghai).'
        for build in page['data']:
            attrs = build['attributes']
            if build['id'] not in members or attrs['expired'] or attrs['processingState'] != 'VALID':
                continue
            version = included['preReleaseVersions', relationship_id(build, 'preReleaseVersion')]['version']
            number = attrs['version']
            key = (tuple(map(int, version.split('.'))), tuple(map(int, number.split('.'))))
            candidates.append((key, build['id'], version, number))

    # Apple can include just 50 beta details on a 200-build page. Read the exact candidate.
    for _, build_id, version, number in sorted(candidates, reverse=True):
        detail = api('/v1/builds/' + urllib.parse.quote(build_id, safe='') + '/buildBetaDetail')['data']['attributes']
        if detail['internalBuildState'] == 'IN_BETA_TESTING':
            break
    else:
        return 'No active internal TestFlight builds.'
    # Select before checking review state so an older build is never submitted as a fallback.
    state = detail['externalBuildState']
    label = f'Summon Bot {version} ({number})'
    if state != 'READY_FOR_BETA_SUBMISSION':
        return f'{label} skipped. External TestFlight state: {state}.'
    if datetime.now(zone).date() != today:
        raise RuntimeError('Beijing date changed during build selection. Run again for the new day.')
    return label + ' — ' + distribute_external(api, build_id, external[0], version, number)


def report(message):
    print(message)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as file:
            print(message, file=file)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--external-latest', action='store_true')
    parser.add_argument('--version')
    parser.add_argument('--build-number')
    args = parser.parse_args()
    if bool(args.version) != bool(args.build_number):
        parser.error('provide both --version and --build-number to resume a previous upload')
    bundle = 'org.lin0.summon'
    if args.external_latest and args.version:
        parser.error('external review always selects the latest internal build')
    if args.version:
        version, build_number = args.version, args.build_number
    elif not args.external_latest:
        signing = pathlib.Path(os.environ['RUNNER_TEMP']) / 'summon-signing'
        with (signing/'Summon.xcarchive/Products/Applications/Summon Bot.app/Info.plist').open('rb') as file:
            info = plistlib.load(file)
        bundle = info['CFBundleIdentifier']
        version, build_number = info['CFBundleShortVersionString'], info['CFBundleVersion']
    api = AppleAPI()
    apps = list(records(api, query('/v1/apps', **{'filter[bundleId]': bundle})))
    if len(apps) != 1:
        raise RuntimeError('Expected exactly one App Store Connect app')
    app_id = apps[0]['id']
    all_groups = list(records(api, '/v1/apps/' + app_id + '/betaGroups?limit=200'))
    name = (os.environ.get('TESTFLIGHT_GROUP') or 'Personal').strip()
    groups = [g for g in all_groups if g['attributes']['name'] == name and g['attributes']['isInternalGroup']]
    if len(groups) != 1:
        raise RuntimeError('Expected one existing internal group named ' + name)

    if args.external_latest:
        report(daily_external(api, app_id, groups[0], all_groups))
        return

    deadline = time.monotonic() + 1800
    previous = None
    while time.monotonic() < deadline:
        try:
            status, build_id = check_build(api, app_id, groups[0], version, build_number)
        except ConnectionError as error:
            status, build_id = str(error), None
        if status != previous:
            print(f'{version} ({build_number}): {status}', flush=True)
            previous = status
        if build_id:
            report(f'Summon Bot {version} ({build_number}) is available in internal TestFlight group {name}.')
            print('TestFlight availability ' + json.dumps(dict(
                available=True, version=version, build=build_number, group=name)))
            return
        time.sleep(30)
    summary = (f'TestFlight distribution is pending for {version} ({build_number}). '
               f'Last Apple state: {previous}. Use the resume action with this version and build number.\n')
    report(summary.strip())
    raise SystemExit(1)


if __name__ == '__main__':
    main()
