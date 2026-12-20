FROM node:20-slim

# Install LaTeX (pdflatex + TikZ packages) and pdf2svg
RUN apt-get update && apt-get install -y --no-install-recommends \
    texlive-latex-base \
    texlive-latex-extra \
    texlive-pictures \
    pdf2svg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files and install dependencies
COPY package*.json ./
RUN npm install --omit=dev

# Copy the rest of the backend code
COPY . .

# Render injects PORT automatically; default to 5000 locally
ENV PORT=5000
EXPOSE 5000

CMD ["node", "server.js"]
