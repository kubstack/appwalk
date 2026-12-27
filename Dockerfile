# The hosted MCP server (see docs/mcp-server.md). The command-line tool does not need it.
FROM node:24-bookworm-slim

WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npx playwright install --with-deps --only-shell chromium

COPY tsconfig.json tsdown.config.ts ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# The browser opens pages that strangers wrote.
USER node
ENV APPWALK_OUTPUT=/tmp/appwalk-output
CMD ["node", "dist/mcp-server.mjs"]
