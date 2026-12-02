FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /bot
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY tweetgif ./tweetgif
# Mount a .env (or pass -e DISCORD_TOKEN=...) and optionally cookies.txt.
CMD ["python", "-m", "tweetgif"]
