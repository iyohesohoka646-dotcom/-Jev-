FROM node:20-bookworm-slim

ENV HOST=0.0.0.0 \
    ALLOW_REMOTE=1 \
    PORT=4173 \
    DECISION_MODE=local \
    PYTHON_BIN=/opt/venv/bin/python

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

RUN python3 -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir -r requirements-b.txt

EXPOSE 4173

CMD ["npm", "start"]
