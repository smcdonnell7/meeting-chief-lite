# Meeting Chief Lite - Docker Image
# Minimal meeting transcript sync and search MCP

FROM node:20-slim AS builder

WORKDIR /app

# Install build dependencies
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source and schema
COPY tsconfig.json ./
COPY schema.sql ./
COPY src/ ./src/

# Build TypeScript
RUN npm run build

# Production image
FROM node:20-slim

WORKDIR /app

# Install runtime dependencies for better-sqlite3
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy package files and install production dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Copy built files and schema
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/schema.sql ./

# Create data directory
RUN mkdir -p /data

# Environment
ENV NODE_ENV=production
ENV DATABASE_PATH=/data/meetings.db

# Expose data volume
VOLUME ["/data"]

# Run MCP server
ENTRYPOINT ["node", "dist/index.js"]
