FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY preview ./preview
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173
USER node
EXPOSE 4173
CMD ["node", "preview/server.js"]
