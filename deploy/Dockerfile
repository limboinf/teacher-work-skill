FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY deploy/requirements-api.txt /tmp/requirements-api.txt
RUN pip install --no-cache-dir -r /tmp/requirements-api.txt
# 整批留痕图导出需要 Chromium；在镜像内以 root 装好系统库，切到服务账号后不再需要网络
RUN python -m playwright install --with-deps chromium
COPY app/ ./app/
COPY assets/ ./assets/
RUN useradd --create-home --uid 10001 app && mkdir -p /app/reports/workbench && chown -R app:app /app
USER app
CMD ["uvicorn", "app.api:app", "--host", "0.0.0.0", "--port", "8765", "--workers", "1"]
