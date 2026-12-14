FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY server.cjs login.html index.html cloud.js ./
EXPOSE 8080
CMD ["node","server.cjs"]
