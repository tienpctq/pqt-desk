# Triển khai API Server PQT Desk (Cloudflare Worker + D1 miễn phí)

API Server này tương thích chuẩn `/api/...` của RustDesk 1.5.5, chạy hoàn toàn miễn phí trên **Cloudflare Workers + Cloudflare D1** tại tên miền **`https://api-remote.pctq.id.vn`**:
* Đăng nhập tài khoản trên PQT Desk (Windows / Android / iPhone).
* Tự động đồng bộ **Sổ địa chỉ cá nhân** (máy con, tên gợi nhớ, thẻ màu, ghi chú, mật khẩu) giữa mọi thiết bị.
* Hỗ trợ **Sổ địa chỉ dùng chung (Shared Address Books)** & danh sách thiết bị đã đăng nhập.
* Có sẵn **Web Quản trị tiếng Việt** ngay tại `https://api-remote.pctq.id.vn/` để tạo thêm tài khoản / đổi mật khẩu / tạo sổ chung.
* Tự động khởi tạo toàn bộ bảng D1 ở lần chạy đầu tiên (không cần chạy SQL thủ công).

## Cách triển khai trên Cloudflare Dashboard (3 phút)

### Bước 1: Tạo D1 Database miễn phí
1. Vào **Cloudflare Dashboard** → menu trái chọn **Storage & Databases** → **D1 SQL Database**.
2. Bấm **Create Database** → đặt tên `pqt-desk-db` → bấm **Create**.

### Bước 2: Tạo Worker API
1. Vào **Workers & Pages** → bấm **`+ Create application`** → **`Start with Hello World!`**.
2. Đặt tên **`pqt-desk-api`** → bấm **`Deploy`**.
3. Bấm **`Edit code`** → xóa hết code mẫu → copy toàn bộ nội dung file `api-worker.js` dán vào → bấm **`Deploy`**.

### Bước 3: Gắn D1 Database vào Worker
1. Quay ra trang Worker `pqt-desk-api` → vào tab **Settings** → mục **Bindings** → bấm **`+ Add`** → chọn **D1 database**.
2. Điền:
   * **Variable name:** `DB` *(bắt buộc đúng chữ `DB` viết hoa)*
   * **D1 database:** chọn `pqt-desk-db`
3. Bấm **Deploy** / **Save**.

### Bước 4: Gắn tên miền riêng `api-remote.pctq.id.vn`
1. Ở trang Worker `pqt-desk-api` → mở tab **Domains** → bấm **`+ Add Domain`**.
2. Nhập subdomain: **`api-remote`** (`.pctq.id.vn`) → bấm **`Add domain`**.

### Bước 5: Kiểm tra & Đổi mật khẩu Admin mặc định
1. Mở https://api-remote.pctq.id.vn/health → hiện `{"ok": true, "d1_bound": true}`.
2. Mở https://api-remote.pctq.id.vn/ → đăng nhập mặc định: **`admin`** / **`PqtDesk@2026`** → bấm **Đổi mật khẩu** ngay để bảo mật!
3. Mở **PQT Desk** → vào **Cài đặt → Tài khoản → Đăng nhập** (với bản chưa build sẵn `api-server`, vào *Cài đặt → Mạng → Máy chủ ID/Relay* điền ô **API Server** = `https://api-remote.pctq.id.vn` trước) → đăng nhập là Sổ địa chỉ sẽ tự đồng bộ ngay!
