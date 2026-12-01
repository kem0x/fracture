FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir aiohttp
COPY server.py ./
COPY dist ./dist
COPY tools ./tools
# Downloads the piano samples into the image; build with --build-arg PIANO=0 to skip.
ARG PIANO=1
RUN if [ "$PIANO" = "1" ]; then python tools/fetch_piano.py; fi
ENV FRACTURE_HOST=0.0.0.0 FRACTURE_DATA=/data
VOLUME /data
EXPOSE 7862
CMD ["python", "server.py"]
