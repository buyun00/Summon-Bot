English | [简体中文](README.md)

# Summon Relay Hub

The hub connects multiple computers. It manages accounts and invitation codes, multiplexes outbound WSS tunnels from PC nodes, aggregates SSE events, hosts static web files and proxies APNs notifications.

The hub stores accounts, invitation codes, node registrations, push-device tokens, pending APNs notification summaries and the inbound webhook routes that nodes publish at `/h/<shortId>`. It stores only a hash of each webhook token. When a node is offline, the hub queues deliveries temporarily and removes them after delivery or expiry. Chat history, attachments and model API keys stay off the hub.

## Self-host with Docker Compose

From the repository root, run the following commands. If already in `relay/`, start with the second command.

```bash
cd relay
docker compose up -d --build
docker logs summon-relay
```

On first startup with an empty database, the logs contain an initial administrator invitation code (`SUMMON-ADMIN-...`).

Point an HTTPS reverse proxy such as Caddy or Nginx at `127.0.0.1:8790` and forward both WebSocket and SSE traffic. A minimal Caddy configuration is

```caddy
summon.example.com {
    reverse_proxy 127.0.0.1:8790
}
```

## Administration

```bash
# Create a trial invitation valid for five uses over seven days
docker exec summon-relay node /app/relay/src/cli.mjs invite create --uses 5 --days 7 --note "Trial invite"

# List or revoke invitations
docker exec summon-relay node /app/relay/src/cli.mjs invite list
docker exec summon-relay node /app/relay/src/cli.mjs invite revoke SUMMON-XXXX-XXXX-XXXX

# List users, disable an account, or reset a password
docker exec summon-relay node /app/relay/src/cli.mjs users list
docker exec summon-relay node /app/relay/src/cli.mjs users disable <userId>
docker exec summon-relay node /app/relay/src/cli.mjs users reset-password <userId> <newPassword>
```

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SUMMON_RELAY_PORT` | `8790` | Listening port |
| `SUMMON_RELAY_DATA_DIR` | `/data` | SQLite data and optional `config/apns.json` and `config/apns.p8` files |
| `SUMMON_RELAY_MAX_UPLOAD_MB` | `20` | Maximum size of a single forwarded attachment, in MB |
| `SUMMON_RELAY_MAX_CONCURRENT_LARGE` | `2` | Maximum concurrent large transfers per account |
| `SUMMON_RELAY_BOOTSTRAP_INVITE` | Generated | Initial administrator invitation code for an empty database |

## Official service regions

Before sign-in, automatic selection queries https://summon.jiayan.ink/hub/region without credentials. Users may choose the Chinese mainland or Global service explicitly. During registration, automatic selection follows the invitation prefix. The fixed endpoints are https://cn.summon.jiayan.ink and https://global.summon.jiayan.ink. Each has its own accounts, paired computers, webhooks and database. Sign out to switch. A failed sign-in never retries the password in another region.

Existing official accounts belong to the mainland service. Keep that region while traveling. Update the hostname of old mainland webhook links to cn.summon.jiayan.ink without changing the path. Self-hosted endpoints retain their custom URL. The global relay process sets SUMMON_RELAY_REGION=global to issue regional invitations.
