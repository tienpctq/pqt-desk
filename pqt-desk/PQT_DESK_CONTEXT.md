# Ngữ cảnh Dự án PQT Desk (Handoff Context cho cuộc trò chuyện mới)

Tài liệu này tóm tắt toàn bộ kiến trúc, cấu hình và trạng thái hiện tại của dự án **PQT Desk** (fork tùy biến từ RustDesk 1.5.5) để bất kỳ cuộc trò chuyện mới nào mở workspace `C:\src\pqt-desk` đều hiểu ngay và tiếp tục phát triển liền mạch.

---

## 1. Thông tin nhận diện & Mục tiêu sản phẩm
* **Tên ứng dụng:** `PQT Desk`
* **Tổ chức / Bundle ID:** `PQT` / `vn.id.pctq.pqtdesk`
* **Kho GitHub:** `https://github.com/tienpctq/pqt-desk` (nhánh chính: `master`)
* **Logo & Bộ nhận diện màu sắc:**
  * Logo màn hình xanh ngọc chữ `PQT` trắng + con trỏ mũi tên vàng (đã tách nền trong suốt ở `pqt-desk/assets/`: `icon.ico`, `icon.png`, `icon-1024.png`, `icon-128.png`, `icon-32.png`, `logo.svg`).
  * Màu chính (Primary Teal): `#006B61` (hover/light `#00897B`, dark `#003E3A`)
  * Màu nhấn (Accent Gold): `#F5B400`

---

## 2. Hạ tầng Server riêng (Đang chạy thật & đã test thành công trên PC + iPhone 5G)
* **Host chạy Server:** Solare Node.js Container (Pterodactyl Linux, IP `92.5.62.168`), khởi chạy song song `hbbs` + `hbbr` qua launcher `server/solare-node/index.js` (trong `OneDrive - evnnpc\Rustdesk`).
* **Cloudflare DNS:** Bản ghi `A` cho `remote.pctq.id.vn` → `92.5.62.168` (**DNS only — đám mây XÁM**, bắt buộc tắt Proxy).
* **Thông số kết nối (đã thêm vào GitHub Repository Secrets của `tienpctq/pqt-desk`):**
  * `RENDEZVOUS_SERVER` = `remote.pctq.id.vn:25782` (`hbbs`)
  * `RELAY_SERVER` = `remote.pctq.id.vn:26536` (`hbbr`)
  * `RS_PUB_KEY` = `KzLlQCtYHt8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=`

---

## 3. Các tính năng tùy biến đã có & Định hướng phát triển tiếp
1. **Branding & Logo:** Đổi tên hiển thị Windows/Android/macOS sang `PQT Desk` và thay toàn bộ icon/logo qua `pqt-desk/patches/apply_pqt_desk.py`.
2. **Giao diện hiện đại:** Đã phối màu xanh ngọc `#006B61` + bo góc trong `flutter/lib/common.dart` — **đang tiếp tục làm đẹp giao diện sâu hơn** theo ý người dùng trong `flutter/lib/`.
3. **Mật khẩu cố định & gọn Taskbar (`hide-cm`):** Bật mặc định `verification-method = use-both-passwords`, `hide-cm = Y`, `allow-hide-cm = Y` để kết nối tự động khi có mật khẩu cố định mà không bật cửa sổ Connection Manager rườm rà ở Taskbar (vẫn giữ icon khay hệ thống minh bạch).
4. **Tính năng Tự động cập nhật phiên bản (`flutter/lib/utils/pqt_updater.dart`):**
   * Tự kiểm tra `https://api.github.com/repos/tienpctq/pqt-desk/releases/latest` sau khi mở app 5 giây.
   * Khi có bản mới hơn (`v1.0.1 > v1.0.0`), hiện hộp thoại tiếng Việt có thanh tiến trình tải và tự chạy cài đè (`--silent-install` với UAC trên Windows).
   * Có thể nâng cấp thêm: gắn nút **"Kiểm tra cập nhật"** trực tiếp vào giao diện chính / trang Cài đặt.

---

## 4. Quy trình Dev Local & Phát hành GitHub Actions
* **Thư mục mã nguồn local:** `C:\src\pqt-desk` (đã cài sẵn Flutter `3.24.5`, Rust `1.75.0`, LLVM `15.0.6`, VS 2022 Build Tools C++, vcpkg commit `9e593bb18ea69cc5095e012465dcd675a822ed0d`).
* **Thư mục công cụ điều khiển (trên OneDrive):** `C:\Users\Admin\OneDrive - evnnpc\Rustdesk\`
  * Nhấp đúp `PQT-Dev-Studio.bat` để mở giao diện điều khiển **PQT Desk Dev Studio** (Bật/Tắt/Hiện cửa sổ/Tự động Hot Reload sau 1 giây mỗi khi lưu file `.dart` trong `C:\src\pqt-desk\flutter\lib\`/Build lại lõi Rust/Push lên GitHub).
* **Lưu ý kỹ thuật khi build local:**
  * File `src/bridge_generated.rs` cần giữ dòng `#[allow(non_camel_case_types)] pub type Dart_Handle = *mut std::ffi::c_void;` nếu sinh lại bằng `flutter_rust_bridge_codegen`.
  * Nếu chỉ sửa giao diện trong `flutter/lib/`, **KHÔNG cần build lại Rust** — chỉ cần lưu file là PQT Desk tự Hot Reload trong 1 giây!
* **Phát hành bản `.exe` / `.apk` mới:**
  * Sửa `appVersion` trong `pqt-desk/pqt-config.json` → Push lên `tienpctq/pqt-desk` → chạy GitHub Action `.github/workflows/pqt-desk-build.yml` (`Build & Release PQT Desk`).
  * Release mới đăng lên sẽ tự động báo cập nhật xuống toàn bộ máy đang cài PQT Desk bản cũ.
