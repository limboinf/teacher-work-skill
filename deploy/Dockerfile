FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY deploy/requirements-api.txt /tmp/requirements-api.txt
RUN pip install --no-cache-dir -r /tmp/requirements-api.txt
COPY api.py batch_service.py homework_marker.py annotations.py rich_text.py ./
COPY assets/ ./assets/
RUN useradd --create-home --uid 10001 app && mkdir -p /app/reports/workbench && chown -R app:app /app
USER app
CMD ["uvicorn", "api:app", "--host", "0.0.0.0", "--port", "8765", "--workers", "1"]
