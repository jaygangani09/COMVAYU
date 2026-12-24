FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY pwa/ ./pwa/
COPY admin-factor.cjs seller-services.cjs branding.cjs integrations.cjs sheets.gs openapi.json crm.js analytics.js notifications.cjs billing.cjs teams.cjs staff.html staff.js admin.js admin.html admin.cjs backup.cjs purchases.js campaigns.js finance.js inventory.js markets.cjs ai.cjs server.cjs login.html index.html cloud.js ./
EXPOSE 8080
CMD ["node","server.cjs"]
