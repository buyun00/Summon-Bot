FROM node:24-bookworm-slim
WORKDIR /opt/summon
COPY package.json package-lock.json ./
COPY bot/package.json ./bot/
COPY capabilities/package.json ./capabilities/
COPY web/package.json ./web/
COPY relay/package.json relay/package-lock.json ./relay/
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN npm ci --prefix relay --ignore-scripts --no-audit --no-fund
COPY bot/src ./bot/src
COPY capabilities ./capabilities
COPY web/backend ./web/backend
COPY web/frontend ./web/frontend
COPY relay/src ./relay/src
COPY scripts ./scripts
COPY bundled-bots ./bundled-bots
COPY bundled-engines ./bundled-engines
COPY bundled-skills ./bundled-skills
COPY release.json ./
COPY tools/replay/gateway.mjs ./gateway.mjs
COPY tools/replay/vision-fixture.mjs ./vision-fixture.mjs
COPY tools/replay/component-host.mjs ./replay-components.mjs
COPY tools/replay ./tools/replay
RUN chmod 700 tools/replay
ENTRYPOINT ["node", "tools/replay/container.mjs"]
