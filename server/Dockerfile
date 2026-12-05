# Built from the repo root:  docker compose -f server/docker-compose.yml up -d --build
FROM node:20-alpine
WORKDIR /app
COPY server/server.js ./
COPY index.html report.html sw.js manifest.webmanifest voice.mp3 icon-180.png icon-192.png icon-512.png ./public/
ENV PORT=8080 DATA_DIR=/data
USER node
EXPOSE 8080
CMD ["node", "server.js"]
