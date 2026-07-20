// ============================================================
// BACKEND MẪU CHO payOS — dùng cho trang "Tiệm Vàng KNJ - Quản lý"
// ============================================================
// File này chạy TRÊN MÁY CHỦ (server), KHÔNG chạy trên trình duyệt.
// Nó giữ bí mật (Client ID / API Key / Checksum Key) an toàn,
// và nói chuyện với payOS thay cho trang web.
//
// Bạn KHÔNG cần hiểu code bên dưới. Chỉ cần làm theo HUONG_DAN.md
// đi kèm để cài đặt và chạy file này.
// ============================================================

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());

// Đọc 3 thông tin bí mật từ file .env (KHÔNG được viết thẳng vào đây)
const PAYOS_CLIENT_ID = process.env.PAYOS_CLIENT_ID;
const PAYOS_API_KEY = process.env.PAYOS_API_KEY;
const PAYOS_CHECKSUM_KEY = process.env.PAYOS_CHECKSUM_KEY;
const PORT = process.env.PORT || 4000;

if (!PAYOS_CLIENT_ID || !PAYOS_API_KEY || !PAYOS_CHECKSUM_KEY) {
  console.error('❌ Thiếu PAYOS_CLIENT_ID / PAYOS_API_KEY / PAYOS_CHECKSUM_KEY trong file .env');
  console.error('   Mở file .env, điền đủ 3 giá trị lấy từ trang quản trị payOS rồi chạy lại.');
  process.exit(1);
}

// Nơi lưu tạm trạng thái đơn hàng (chỉ để demo — khi tắt server sẽ mất dữ liệu này,
// dữ liệu đơn hàng thật của bạn vẫn nằm trong trang web / Google Sheet như cũ)
const orders = new Map(); // orderCode -> { status: 'PENDING' | 'PAID', amount, description }

// Hàm tạo chữ ký (signature) theo đúng quy tắc của payOS để xác thực yêu cầu
function createSignature(dataObj, checksumKey) {
  const sorted = Object.keys(dataObj).sort();
  const raw = sorted.map(k => `${k}=${dataObj[k]}`).join('&');
  return crypto.createHmac('sha256', checksumKey).update(raw).digest('hex');
}

// ---- 1. API: Tạo link/QR thanh toán ----
app.post('/api/create-payment', async (req, res) => {
  try {
    const { amount, description } = req.body;
    if (!amount || amount <= 0) {
      return res.status(400).json({ error: 'Thiếu số tiền (amount) hợp lệ' });
    }

    const orderCode = Date.now() % 1000000000; // mã đơn hàng tạm, tăng dần theo thời gian

    const body = {
      orderCode,
      amount: Math.round(amount),
      description: (description || 'Thanh toan don hang').slice(0, 25), // payOS giới hạn ~25 ký tự
      returnUrl: process.env.RETURN_URL || 'https://your-domain.example.com/success',
      cancelUrl: process.env.CANCEL_URL || 'https://your-domain.example.com/cancel',
    };
    const signature = createSignature(
      {
        amount: body.amount,
        cancelUrl: body.cancelUrl,
        description: body.description,
        orderCode: body.orderCode,
        returnUrl: body.returnUrl,
      },
      PAYOS_CHECKSUM_KEY
    );

    const payosRes = await fetch('https://api-merchant.payos.vn/v2/payment-requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': PAYOS_CLIENT_ID,
        'x-api-key': PAYOS_API_KEY,
      },
      body: JSON.stringify({ ...body, signature }),
    });
    const payosData = await payosRes.json();

    if (payosData.code !== '00') {
      console.error('payOS trả lỗi:', payosData);
      return res.status(400).json({ error: payosData.desc || 'payOS từ chối yêu cầu' });
    }

    orders.set(String(orderCode), { status: 'PENDING', amount: body.amount, description: body.description });

    res.json({
      orderCode,
      checkoutUrl: payosData.data.checkoutUrl,
      qrCode: payosData.data.qrCode,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi server: ' + err.message });
  }
});

// ---- 2. API: Trang web hỏi "đơn này đã trả tiền chưa?" ----
app.get('/api/payment-status/:orderCode', (req, res) => {
  const order = orders.get(String(req.params.orderCode));
  if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  res.json({ status: order.status });
});

// ---- 3. Webhook: payOS gọi vào đây MỖI KHI có tiền về, để báo "đã thanh toán" ----
app.post('/api/payos-webhook', (req, res) => {
  try {
    const { data, signature } = req.body;
    if (!data || !signature) return res.status(400).json({ error: 'Thiếu dữ liệu' });

    // Kiểm tra chữ ký để chắc chắn đây thật sự là payOS gửi, không phải kẻ giả mạo
    const expectedSig = createSignature(data, PAYOS_CHECKSUM_KEY);
    if (expectedSig !== signature) {
      console.warn('⚠️ Webhook có chữ ký không khớp — bỏ qua (có thể là giả mạo)');
      return res.status(400).json({ error: 'Chữ ký không hợp lệ' });
    }

    const orderCode = String(data.orderCode);
    if (orders.has(orderCode) && data.code === '00') {
      orders.get(orderCode).status = 'PAID';
      console.log(`✅ Đơn hàng ${orderCode} đã được thanh toán`);
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/', (req, res) => res.send('Backend payOS đang chạy OK ✅'));

app.listen(PORT, () => {
  console.log(`🚀 Backend payOS đang chạy tại http://localhost:${PORT}`);
});
