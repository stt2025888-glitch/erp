FROM node:22 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22
WORKDIR /app
ENV NODE_ENV=production WEB_DIR=/app/apps/web/dist
COPY --from=build /app /app
USER node
EXPOSE 3000
# 先执行新增的数据库迁移,成功后才启动
CMD ["sh", "-c", "npm run db:migrate && exec node apps/api/dist/main.js"]
