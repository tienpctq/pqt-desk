# Triển khai Proxy Cập nhật PQT Desk (`https://update-remote.pctq.id.vn`)

Cloudflare Worker này làm cầu nối + bộ đệm (cache 5 phút) từ GitHub Releases về tên miền riêng `update-remote.pctq.id.vn`:
* Máy con trong mạng công ty/cơ quan **chỉ kết nối tới `update-remote.pctq.id.vn`** (không chạm `github.com` / `api.github.com` / `objects.githubusercontent.com`).
* Không bị dính giới hạn `60 request/giờ` theo IP NAT của GitHub API.
* Tự động stream file `.exe` / `.apk` qua Cloudflare HTTPS 443 và giữ nguyên kiểm tra toàn vẹn `SHA-256`.

## Cách triển khai trong 2 phút (không cần cài công cụ)
1. Vào **Cloudflare Dashboard** → mục **Workers & Pages** → bấm **Create** → chọn **Create Worker**.
2. Đặt tên Worker: `pqt-desk-update-proxy` → bấm **Deploy**.
3. Bấm **Edit code** → xóa hết code mẫu → dán toàn bộ nội dung file `update-proxy-worker.js` vào → bấm **Deploy**.
4. Vào tab **Settings** → **Domains & Routes** → bấm **Add** → chọn **Custom domain** → nhập:
   ```
   update-remote.pctq.id.vn
   ```
   Cloudflare sẽ tự tạo bản ghi DNS và cấp chứng chỉ SSL HTTPS miễn phí trong vài giây.
5. Kiểm tra hoạt động bằng cách mở trình duyệt vào:
   * `https://update-remote.pctq.id.vn/health`
   * `https://update-remote.pctq.id.vn/update-manifest.json`
   *(Nếu muốn bỏ qua cache 5 phút ngay sau khi vừa phát hành Release mới, mở `?nocache=1`.)*
