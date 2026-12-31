# PQT Desk — Bộ Đóng Gói & Phát Hành Phiên Bản Riêng

Thư mục `pqt-desk/` chứa toàn bộ nhận diện thương hiệu, mã nguồn tùy biến giao diện và cơ chế **Tự động cập nhật phiên bản (Auto-Updater)** cho **PQT Desk**, kết nối sẵn vào Server riêng trên Solare của bạn.

---

## Những tính năng đã được tích hợp sẵn

1. **Thương hiệu & Logo `PQT Desk`:**
   * Đã tách nền trong suốt từ ảnh logo của bạn và tạo đầy đủ bộ icon: `icon.ico` (6 độ phân giải 16–256px), `icon.png` (512px), `icon-1024.png`, `icon-128.png`, `icon-32.png`, `logo.svg`.
   * Đổi tên hiển thị Windows, Android, macOS, tiêu đề cửa sổ và metadata file cài đặt sang **PQT Desk**.
2. **Giao diện hiện đại đồng bộ logo:**
   * Phối lại màu chủ đạo từ xanh dương mặc định sang **Xanh ngọc PQT (`#006B61` / `#00897B`) + điểm nhấn Vàng (`#F5B400`)**, bo góc mềm mại (`BorderRadius 8–16px`).
3. **Tự động truy cập bằng mật khẩu cố định & gọn Taskbar (`hide-cm`):**
   * Bật mặc định `verification-method = use-both-passwords` (đặt mật khẩu cố định 1 lần là kết nối tự động không cần bấm Chấp nhận) và `hide-cm = Y` / `allow-hide-cm = Y` để thu gọn cửa sổ Connection Manager khỏi thanh Taskbar *(vẫn giữ biểu tượng khay hệ thống gọn gàng, minh bạch)*.
4. **Tính năng Tự động kiểm tra & Cập nhật phiên bản mới (`pqt_updater.dart`):**
   * Sau khi mở ứng dụng 5 giây, PQT Desk tự động kiểm tra phiên bản mới nhất trên **GitHub Releases** của chính repo bạn.
   * Khi bạn phát hành bản mới (ví dụ `v1.0.1`), các máy đang chạy `v1.0.0` sẽ hiện hộp thoại **"Có phiên bản mới — PQT Desk"** kèm ghi chú thay đổi.
   * Người dùng bấm **"Cập nhật ngay"** → tự động tải file mới (có thanh tiến trình %), tự cài đè và khởi động lại lên bản mới nhất!
5. **Khóa cứng Server Solare:**
   * `RENDEZVOUS_SERVER` = `remote.pctq.id.vn:25782`
   * `RELAY_SERVER` = `remote.pctq.id.vn:26536`
   * `RS_PUB_KEY` = `KzLlQCtYht8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=`

---

## Hướng dẫn Build bản `PQT Desk v1.0.0` đầu tiên trên GitHub Actions

### Bước 1: Fork mã nguồn `rustdesk/rustdesk` về tài khoản GitHub của bạn
1. Mở trình duyệt vào: https://github.com/rustdesk/rustdesk
2. Nhấn **Fork** ở góc trên bên phải → đặt tên repo là **`pqt-desk`** (hoặc giữ nguyên `rustdesk`) → bấm **Create fork**.
3. Trong repo vừa Fork, vào **Settings → Actions → General**:
   * *Actions permissions:* chọn **Allow all actions and reusable workflows**.
   * *Workflow permissions:* chọn **Read and write permissions** → bấm **Save**.

### Bước 2: Thêm 3 Secrets kết nối Server Solare
Trong repo Fork, vào **Settings → Secrets and variables → Actions → New repository secret**, thêm 3 Secret:

| Name | Secret |
| :--- | :--- |
| `RENDEZVOUS_SERVER` | `remote.pctq.id.vn:25782` |
| `RELAY_SERVER` | `remote.pctq.id.vn:26536` |
| `RS_PUB_KEY` | `KzLlQCtYht8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=` |

### Bước 3: Đưa thư mục `pqt-desk/` vào repo Fork
*(Bạn có thể cài Git tại https://git-scm.com/download/win hoặc dùng **GitHub Desktop** cho nhanh gọn)*:
```powershell
git clone https://github.com/<TEN_GITHUB_CUA_BAN>/pqt-desk.git C:\src\pqt-desk
cd C:\src\pqt-desk

# Copy thu muc pqt-desk vao trong repo
Copy-Item -Recurse "C:\Users\Admin\OneDrive - evnnpc\Rustdesk\pqt-desk" ".\pqt-desk"
Copy-Item ".\pqt-desk\workflow\pqt-publish-release.yml" ".\.github\workflows\pqt-publish-release.yml"

# Tu dong tich hop buoc patch PQT Desk vao flutter-build.yml (chay bang PowerShell, khong can cai Python)
powershell -ExecutionPolicy Bypass -File .\pqt-desk\patches\inject_workflow.ps1 -RepoPath .

# Day len GitHub
git add .
git commit -m "Add PQT Desk branding, modern theme, hide-cm & auto-updater"
git push origin master
```

### Bước 4: Build và Phát hành phiên bản `v1.0.0`
1. Vào tab **Actions** trên GitHub repo của bạn → chọn **Flutter Nightly Build** → bấm **Run workflow** → nhập `pqt_version = 1.0.0` → **Run workflow** (chờ ~25–35 phút để GitHub biên dịch xong file `.exe` Windows và `.apk` Android).
2. Khi build xong (hiện dấu tích xanh), vào tiếp tab **Actions** → chọn **Publish PQT Desk Release** → bấm **Run workflow**:
   * `version`: `1.0.0`
   * `release_notes`: `Phiên bản PQT Desk đầu tiên`
3. Vào mục **Releases** tải file **`PQT-Desk-v1.0.0-...-x86_64.exe`** về cài lên máy!

---

## Sau này muốn đẩy bản cập nhật mới (`v1.0.1`, `v1.0.2`...)
1. Chỉnh sửa giao diện / thêm tính năng trong `pqt-desk/` rồi `git push`.
2. Chạy **Flutter Nightly Build** với `pqt_version = 1.0.1`.
3. Chạy **Publish PQT Desk Release** với `version = 1.0.1` + ghi chú thay đổi.
4. **Tất cả các máy đang cài `PQT Desk v1.0.0` sẽ tự hiện thông báo "Có phiên bản mới — PQT Desk v1.0.1"**, người dùng bấm **Cập nhật ngay** là tự tải và cài đè lên bản mới!
