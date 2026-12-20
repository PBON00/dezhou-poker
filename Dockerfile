FROM node:24-alpine

WORKDIR /app
COPY app/ ./

RUN mkdir -p /data && chown node:node /data

ENV PORT=18089 DB_PATH=/data/poker.db
VOLUME /data
EXPOSE 18089

USER node
CMD ["node", "server.js"]
