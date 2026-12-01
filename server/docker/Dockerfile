# Fanshelf as a container – for a home server (network mode with password login).
# Build from the Fanshelf folder:  docker build -f docker/Dockerfile -t fanshelf:local .
FROM python:3.13-slim
# openssl: certificate for the optional HTTPS of the home network access (port 7342)
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY fanshelf.py ./
COPY core/ core/
COPY web/ web/
ENV FANSHELF_DATA=/data \
    FANSHELF_HOST=0.0.0.0 \
    PYTHONUNBUFFERED=1
EXPOSE 7341 7342
HEALTHCHECK --interval=60s --timeout=5s \
  CMD python3 -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:7341/api/health', timeout=4).status == 200 else 1)"
CMD ["python3", "fanshelf.py", "--quiet", "--port", "7341"]
