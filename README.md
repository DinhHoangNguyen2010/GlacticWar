# GALACTIC WAR – Deploy on Render + MongoDB Atlas

## 1. Cấu trúc thư mục
- `server.js`: Express + Socket.IO server quản lý phòng, đồng bộ vị trí/chiến đấu realtime và kết nối MongoDB.
- `models/PlayerProfile.js`: Schema lưu hồ sơ, tiền `credits`, `exp`, `level`, `kills`, `deaths`, `wins`, skin và bạn bè.
- `models/GameRoom.js`: Schema lưu phòng đấu PvP & Dungeon Boss, tỷ số và HP Boss.
- `public/index.html`: Giao diện 3D Three.js + Socket.IO client.

## 2. Tạo MongoDB Atlas Database
1. Đăng nhập MongoDB Atlas -> tạo Cluster miễn phí (M0).
2. Vào **Network Access** -> bấm **Add IP Address** -> chọn **Allow Access From Anywhere** (`0.0.0.0/0`).
3. Vào **Database Access** -> tạo user & mật khẩu -> copy chuỗi kết nối:
   `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/galactic_war?retryWrites=true&w=majority`

## 3. Deploy lên Render
1. Đẩy thư mục này lên GitHub repo.
2. Trên Render Dashboard -> **New +** -> **Web Service** -> chọn repo.
3. Cấu hình:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
4. Trong mục **Environment Variables**, thêm:
   - `MONGODB_URI`: chuỗi kết nối MongoDB Atlas của bạn.
5. Bấm **Deploy Web Service**.
