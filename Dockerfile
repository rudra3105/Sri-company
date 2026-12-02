FROM node:22-slim
WORKDIR /app
COPY . .
ENV WMS_DB=/data/wms.db PORT=3000
EXPOSE 3000
CMD ["node", "start.js"]
