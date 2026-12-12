# edgetunnel-hono —— Node 入口镜像
FROM node:22-alpine

WORKDIR /app

# 只装运行时依赖，跳过 devDependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY README.md LICENSE ./

ENV NODE_ENV=production \
    PORT=8787

EXPOSE 8787

# 用非 root 跑
USER node

CMD ["node", "src/server/node.js"]