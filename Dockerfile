FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY bot.js rcc-node.mjs rcc-pull.mjs rcc-queue.mjs ./
ENV NODE_ENV=production
CMD ["node","bot.js"]
