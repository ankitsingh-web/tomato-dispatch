FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chown=node:node src ./src
COPY --chown=node:node migrations ./migrations
ENV NODE_ENV=production
EXPOSE 3000
USER node
CMD ["npm","start"]
