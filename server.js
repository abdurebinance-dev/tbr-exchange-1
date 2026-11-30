require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const multer = require('multer');
const axios = require('axios');
const { ethers } = require('ethers');

const {
    generateRegistrationOptions,
    verifyRegistrationResponse,
    generateAuthenticationOptions,
    verifyAuthenticationResponse
} = require('@simplewebauthn/server');

const RP_NAME = 'TBR Exchange';
const RP_ID = 'tbrexchange.com';
const EXPECTED_ORIGINS = ['https://tbrexchange.com', 'https://www.tbrexchange.com', 'https://tbr-exchange-backend.onrender.com'];

const VirtualCard = require('./models/VirtualCard');

const upload = multer({ dest: 'uploads/' });

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'tbr_exchange_secret_key_2026';

// Google OAuth Client Setup
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '661544926174-8kp01crhke9m1vmjf6kcts5o2e7sqek8.apps.googleusercontent.com';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

// Brevo API Key & Sender Email Setup
const BREVO_API_KEY = process.env.BREVO_API_KEY ? process.env.BREVO_API_KEY.trim() : '';
const EMAIL_FROM = process.env.EMAIL_FROM || 'tbrexchange@gmail.com';
const TATUM_API_KEY = process.env.TATUM_API_KEY ? process.env.TATUM_API_KEY.trim() : '';

// 🔥 BscScan API Key & USDT Contract (BSC Mainnet) Setup 🔥
const BSCSCAN_API_KEY = process.env.BSCSCAN_API_KEY || 'YQ8VA5KJMDM99NY81V9D31BKW2F724YTYT';
const USDT_CONTRACT_ADDRESS = '0x55d398326f99059ff775485246999027b3197955'; // USDT on BSC

// 🔥 Master Wallet & Web3 Setup 🔥
const MASTER_WALLET_PRIVATE_KEY = process.env.MASTER_WALLET_PRIVATE_KEY;
const provider = new ethers.JsonRpcProvider('https://bsc-dataseed.binance.org/');
const masterWallet = MASTER_WALLET_PRIVATE_KEY ? new ethers.Wallet(MASTER_WALLET_PRIVATE_KEY, provider) : null;
const usdtAbi = [
    "function transfer(address to, uint amount) returns (bool)",
    "function balanceOf(address account) view returns (uint256)",
    "function decimals() view returns (uint8)"
];
const usdtContractMaster = masterWallet ? new ethers.Contract(USDT_CONTRACT_ADDRESS, usdtAbi, masterWallet) : null;

const rateLimit = require('express-rate-limit');

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many attempts. Please try again after 15 minutes.' }
});

const financeLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests. Please wait 10 minutes.' }
});

function sanitizeText(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;').trim();
}

// 🛡️ የደህንነት መከላከያዎች (130/100 A+ Score) 🛡️
app.use((req, res, next) => {
    // 1. 'unsafe-inline' ከ script-src ላይ ጠፍቷል!
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com https://accounts.google.com; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://accounts.google.com; font-src 'self' data: https://cdnjs.cloudflare.com; img-src 'self' data: blob: https:; connect-src 'self' https://tbr-exchange-backend.onrender.com wss: https://api.brevo.com https://bsc-dataseed.binance.org https://accounts.google.com; frame-src 'self' https://accounts.google.com; object-src 'none'; frame-ancestors 'none'; form-action 'self';"
    );
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

    next();
});

app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'token', 'x-auth-token', 'Cache-Control', 'Pragma']
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));


const publicPath = path.join(process.cwd(), 'public');
app.use(express.static(publicPath));
app.use('/uploads', express.static('uploads'));

// ============================================================================
// 📦 ALL MONGOOSE SCHEMAS & MODELS 📦
// ============================================================================

// 1. User Schema & Model
const userSchema = new mongoose.Schema({
    email: { type: String, required: true, unique: true, index: true, lowercase: true, trim: true },
    phone: { type: String, index: true },
    password: { type: String, required: true },
    fullName: {
        type: String,
        default: function() {
            return this.email ? this.email.split('@')[0] : 'User';
        }
    },
    avatar: { type: String, default: '' },
    traderUsername: { type: String, default: '', index: true },
    userId: { type: String, index: true },
    numericId: { type: Number, index: true },

    paymentMethods: [{
        type: { type: String, required: true },
        name: { type: String }, // ለድሮዎቹ ዳታዎች
        account: { type: String }, // ለድሮዎቹ ዳታዎች
        accountName: { type: String }, // ለአዲሶቹ
        accountNumber: { type: String }, // ለአዲሶቹ
        isDefault: { type: Boolean, default: false }
    }],

    bscAddress: { type: String, default: '', index: true },
    bscPrivateKey: { type: String, default: '' },
    balance: { type: Number, default: 0 },
    lockedBalance: { type: Number, default: 0 },
    creditedChainBalance: { type: Number, default: 0 }, // ከብሎክቼይን የተነበበውን በትክክል መመዝገቢያ
    depositLockUntil: { type: Date }, // ዲፖዚት ሲደረግ እንዳይደራረብ መቆለፊያ
    withdrawLockUntil: { type: Date }, // ወጪ ሲደረግ እንዳይደራረብ መቆለፊያ
    dailyWithdrawnAmount: { type: Number, default: 0 },
    dailyWithdrawnDate: { type: Date },

    verificationCode: String,
    verificationCodeExpire: Date,
    isVerified: { type: Boolean, default: false },
    isAdmin: { type: Boolean, default: false },
    role: { type: String, default: 'user' },
    kycStatus: { type: String, default: 'unverified', index: true },
    kycData: {
        type: Object,
        select: false
    },
    isBanned: { type: Boolean, default: false },
    hasBeenWarned: { type: Boolean, default: false },
    resetToken: String,
    resetTokenExpire: Date,
    loginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date },
    lastActive: { type: Date, default: Date.now },
    activeSessions: { type: Array, default: [] }
}, { timestamps: true });

const User = mongoose.models.User || mongoose.model('User', userSchema);

// 2. Transaction Schema & Model
const transactionSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    email: { type: String, index: true },
    type: { type: String, default: 'p2p_trade', index: true },
    amount: { type: Number, required: true },
    fee: { type: Number, default: 0 },
    status: { type: String, default: 'completed', index: true },
    destinationAddress: { type: String, default: '' },
    txHash: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now, index: true }
});

const Transaction = mongoose.models.Transaction || mongoose.model('Transaction', transactionSchema);

// 3. Settings Schema & RAM Cache
const settingSchema = new mongoose.Schema({
    buyRate: { type: Number, default: 135 },
    sellRate: { type: Number, default: 140 },
    platformFee: { type: Number, default: 0.5 },
    updatedAt: { type: Date, default: Date.now }
});

const Setting = mongoose.models.Setting || mongoose.model('Setting', settingSchema);
let cachedSystemSettings = null;

async function getFastSystemSettings() {
    if (cachedSystemSettings) return cachedSystemSettings;
    let s = await Setting.findOne({}).lean();
    if (!s) {
        s = await Setting.create({ buyRate: 135, sellRate: 140, platformFee: 0.5 });
        s = s.toObject ? s.toObject() : s;
    }
    cachedSystemSettings = s;
    return s;
}

// 4. KYC Schema & Model
const kycSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false, index: true },
    fullName: { type: String, required: true },
    email: { type: String, default: '', index: true },
    idNumber: { type: String },
    dob: { type: String },
    address: { type: String },
    docType: { type: String, default: 'national_id' },
    frontImage: { type: String, required: true },
    backImage: { type: String },
    selfieImage: { type: String, required: true },
    status: { type: String, default: 'pending', index: true },
    rejectionReason: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now, index: true }
});

const KYC = mongoose.models.KYC || mongoose.model('KYC', kycSchema);

// 5. Passkey Schema & Model
const passkeySchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    credentialId: { type: String, required: true, unique: true },
    credentialPublicKey: { type: String, required: true },
    counter: { type: Number, default: 0 },
    deviceType: { type: String, default: 'singleDevice' },
    backedUp: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now }
});

const Passkey = mongoose.models.Passkey || mongoose.model('Passkey', passkeySchema);

// 6. P2P Ad Schema & Model
const adSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    email: { type: String, required: true, index: true },
    name: { type: String, required: true },
    tradeType: { type: String, enum: ['buy', 'sell'], required: true, index: true },
    price: { type: Number, required: true },
    totalAmount: { type: Number, required: true },
    minLimit: { type: Number, required: true },
    maxLimit: { type: Number, required: true },
    paymentMethods: [{ type: String }],
    verificationLevel: { type: String, default: 'Anyone (no restriction)' },
    termsConditions: { type: String, default: '' },
    status: { type: String, default: 'active', index: true },
    createdAt: { type: Date, default: Date.now, index: true }
});

const Ad = mongoose.models.Ad || mongoose.model('Ad', adSchema);
let adsCacheData = null;
let adsCacheTime = 0;

// 7. P2P Trade Schema & Model
const tradeSchema = new mongoose.Schema({
    tradeNumber: { type: String, required: true, index: true },
    adId: { type: mongoose.Schema.Types.ObjectId, ref: 'Ad' },
    tradeType: { type: String, enum: ['buy', 'sell'], required: true },
    buyerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    sellerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    buyerName: { type: String, default: 'Buyer' },
    sellerName: { type: String, default: 'Seller' },
    buyerEmail: { type: String, default: '', index: true },
    sellerEmail: { type: String, default: '', index: true },
    buyerAvatar: { type: String, default: '' },
    sellerAvatar: { type: String, default: '' },
    unitPrice: { type: Number, required: true },
    etbAmount: { type: Number, required: true },
    usdtAmount: { type: Number, required: true },
    feePercent: { type: Number, default: 0.5 },
    buyerFeeUsdt: { type: Number, default: 0 },
    sellerFeeUsdt: { type: Number, default: 0 },
    totalPlatformFeeUsdt: { type: Number, default: 0 },
    sellerTotalDeductedUsdt: { type: Number, default: 0 },
    deductedFromAdUsdt: { type: Number, default: 0 },
    deductedFromWalletUsdt: { type: Number, default: 0 },
    netUsdt: { type: Number, default: 0 },
    paymentMethod: { type: String, required: true },
    paymentDetails: {
        accountName: { type: String, default: '' },
        accountNumber: { type: String, default: '' },
        bankName: { type: String, default: '' }
    },
    receiptImage: { type: String, default: '' },
    warningExtended: { type: Boolean, default: false },
    disputeReason: { type: String, default: '' },
    disputeOpenedBy: { type: String, default: '' },
    disputeWinner: { type: String, default: '' },
    resolvedByAdmin: { type: Boolean, default: false },
    resolvedAt: { type: Date },
    status: {
        type: String,
        enum: ['funds_locked', 'payment_sent', 'completed', 'cancelled', 'disputed', 'resolved', 'refunded'],
        default: 'funds_locked',
        index: true
    },
    messages: [{
        senderId: { type: String },
        senderName: { type: String },
        text: { type: String, default: '' },
        image: { type: String, default: '' },
        isSystem: { type: Boolean, default: false },
        createdAt: { type: Date, default: Date.now }
    }],
    expiresAt: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now, index: true }
});

const Trade = mongoose.models.Trade || mongoose.model('Trade', tradeSchema);

// 8. Notification Schema & Model
const notificationSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    email: { type: String, index: true, lowercase: true, trim: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: { type: String, default: 'info' },
    link: { type: String, default: 'dashboard.html' },
    isRead: { type: Boolean, default: false, index: true },
    createdAt: { type: Date, default: Date.now, index: true }
});

const Notification = mongoose.models.Notification || mongoose.model('Notification', notificationSchema);

// ============================================================================
// ⚡ ULTRA-FAST AVATAR CACHE & NON-BLOCKING URL GENERATOR (0.000ms!) ⚡
// ============================================================================
const avatarBinaryCache = new Map();
const tradeStatsCache = new Map();

function setAvatarInMemoryCache(userId, rawAvatarStr) {
    if (!userId) return false;
    const key = String(userId);
    const raw = rawAvatarStr ? String(rawAvatarStr).trim() : '';
    const v = Date.now();
    if (!raw) {
        avatarBinaryCache.set(key, { hasAvatar: false, v });
        return false;
    }
    if (raw.startsWith('data:image')) {
        const matches = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (matches && matches[2]) {
            const mimeType = matches[1];
            const buffer = Buffer.from(matches[2], 'base64');
            avatarBinaryCache.set(key, { hasAvatar: true, isBinary: true, mimeType, buffer, v });
            return true;
        }
    }
    avatarBinaryCache.set(key, { hasAvatar: true, isUrl: true, url: raw, v });
    return true;
}

async function ensureAvatarCached(userId) {
    if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) return false;
    const key = String(userId);
    if (avatarBinaryCache.has(key)) {
        return avatarBinaryCache.get(key).hasAvatar;
    }
    try {
        const u = await User.findById(key).select('avatar').lean();
        return setAvatarInMemoryCache(key, u && u.avatar);
    } catch (e) {
        return false;
    }
}

function getFastAvatarUrl(userId) {
    if (!userId) return '';
    const key = String(userId);
    const entry = avatarBinaryCache.get(key);
    if (entry && entry.hasAvatar === false) return '';
    const v = (entry && entry.v) ? entry.v : 1;
    return `/api/user-avatar/${key}?v=${v}`;
}

app.get('/api/user-avatar/:id', async (req, res) => {
    try {
        const key = String(req.params.id || '').trim();
        const exists = await ensureAvatarCached(key);
        if (!exists) return res.status(404).end();

        const entry = avatarBinaryCache.get(key);
        res.setHeader('Cache-Control', 'public, max-age=300');
        if (entry.isBinary) {
            res.setHeader('Content-Type', entry.mimeType);
            return res.send(entry.buffer);
        }
        if (entry.isUrl) {
            return res.redirect(entry.url);
        }
        res.status(404).end();
    } catch (e) {
        res.status(404).end();
    }
});

// --- ⚡ Fast MongoDB Connection & Hacker Account Flush ⚡ ---
mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/tbr_exchange')
.then(async () => {
    console.log('MongoDB Database Connected Successfully!');

    // 🛑 የሀከሩን አካውንቶች እና ፖስቶች በቋሚነት ማጥፊያ (Flush) 🛑
    try {
        const hackerEmails = [
            'daniel_frxt@yopmail.com', 
            'danielabebe43@atomicmail.io', 
            'daniel_fnxt@yopmail.com',
            'gmastewal2@gmail.com',
            'tbrex1791715715@maxxspace.com',
            'tbrex1791715645@maxxspace.com'
        ];
        const hackerUsers = await User.find({ email: { $in: hackerEmails } }).select('_id').lean();
        const hackerIds = hackerUsers.map(u => u._id);

        if (hackerIds.length > 0) {
            await Ad.deleteMany({ userId: { $in: hackerIds } });
            await Trade.deleteMany({ $or: [{ buyerId: { $in: hackerIds } }, { sellerId: {$in: hackerIds } }] });
            const deletedHackers = await User.deleteMany({ _id: { $in: hackerIds } });
            console.log(`🛡️ Security Flush: Permanently removed ${deletedHackers.deletedCount} hacker accounts and their data.`);
        } else {
            console.log(`🛡️ Security Flush: No hacker accounts found.`);
        }
    } catch (e) {
        console.error('Flush Error:', e.message);
    }

    setImmediate(async () => {
        try {
            await User.updateMany(
                { 'kycData.frontImage': { $exists: true } },
                { $unset: { 'kycData.frontImage': '', 'kycData.backImage': '', 'kycData.selfieImage': '' } }
            );

            await getFastSystemSettings();
            await assignIdsToExistingUsers();
            await assignWalletsToExistingUsers();
            console.log('⚡ Database speed optimization & background checks completed!');
        } catch (migrationErr) {
            console.error('Background Migration Notice:', migrationErr.message);
        }
    });
})
.catch(err => console.error('MongoDB Connection Error:', err));

const pendingUsers = {};

function generateBscWallet() {
    try {
        const wallet = ethers.Wallet.createRandom();
        return {
            address: wallet.address,
            privateKey: wallet.privateKey
        };
    } catch (error) {
        console.error("Wallet Generation Error:", error.message);
        return { address: '', privateKey: '' };
    }
}

// --- 🔥 Smart & Fast Admin Middlewares (100% SECURED) 🔥 ---
const verifyAdmin = async (req, res, next) => {
    try {
        const authHeader = req.headers['authorization'] || req.headers['Authorization'];
        let token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

        if (!token) token = req.headers['token'] || req.headers['x-auth-token'];
        if (token) token = String(token).replace(/^["']|["']$/g, '').trim();

        if (!token || token === 'null' || token === 'undefined') {
            return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
        }

        const verified = jwt.verify(token, JWT_SECRET);
        const user = await User.findById(verified.id || verified._id).select('_id email isAdmin role isBanned fullName').lean();
        
        if (!user || user.isBanned) {
            return res.status(403).json({ success: false, message: 'Access denied or account banned.' });
        }

        if (!user.isAdmin && user.role !== 'super_admin' && user.role !== 'finance_admin') {
            return res.status(403).json({ success: false, message: 'Access denied. Admin privileges required.' });
        }

        req.user = user;
        next();
    } catch (err) {
        return res.status(403).json({ success: false, message: 'Invalid or expired admin token.' });
    }
};

const verifyFinanceAdmin = verifyAdmin;
const verifyAdminToken = verifyAdmin;

const verifyToken = async (req, res, next) => {
    try {
        const authHeader = req.headers['authorization'] || req.headers['Authorization'];
        let token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

        if (!token) token = req.headers['token'] || req.headers['x-auth-token'];
        if (token) token = String(token).replace(/^["']|["']$/g, '').trim();

        if (!token || token === 'null' || token === 'undefined') {
            return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
        }

        const verified = jwt.verify(token, JWT_SECRET);
        
        // 🛑 ዳታቤዝ ላይ ዩዘሩ መታገዱን (Banned) መረጋገጥ አለበት
        const user = await User.findById(verified.id || verified._id).select('_id email isAdmin isBanned').lean();
        if (!user || user.isBanned) {
            return res.status(403).json({ success: false, message: 'Access denied. User banned or not found.' });
        }

        req.user = {
            id: user._id,
            email: user.email,
            isAdmin: user.isAdmin
        };
        return next();
    } catch (err) {
        return res.status(403).json({ success: false, message: 'Invalid or expired token.' });
    }
};

async function sendEmailViaBrevo({ to, subject, htmlContent }) {
    console.log(`\n📧 [EMAIL SYSTEM] Attempting to send email to: ${to}`);
    console.log(`📧 [EMAIL SYSTEM] Subject: ${subject}`);
    
    if (!BREVO_API_KEY) {
        console.error('❌ [EMAIL ERROR] BREVO_API_KEY is completely missing in Render Environment Variables!');
        return; 
    }

    try {
        console.log(`⏳ [EMAIL SYSTEM] Connecting to Brevo API...`);
        const response = await axios.post('https://api.brevo.com/v3/smtp/email', {
            sender: { email: EMAIL_FROM, name: 'TBR Exchange' },
            to: [{ email: to }],
            subject: subject,
            htmlContent: htmlContent
        }, {
            headers: {
                'accept': 'application/json',
                'api-key': BREVO_API_KEY,
                'content-type': 'application/json'
            }
        });
        console.log(`✅ [EMAIL SUCCESS] Email sent successfully to ${to}. Brevo Message ID: ${response.data.messageId}`);
        return response.data;
    } catch (error) {
        if (error.response) {
            console.error('❌ [BREVO API REJECTED]:', JSON.stringify(error.response.data));
            console.error('❌ [BREVO API STATUS CODE]:', error.response.status);
        } else if (error.request) {
            console.error('❌ [BREVO NO RESPONSE]: The request was made but no response was received from Brevo servers.');
        } else {
            console.error('❌ [AXIOS ERROR]:', error.message);
        }
    }
}

async function notifyUser({ userId, email, title, message, type = 'info', link = 'dashboard.html', sendEmail = true }) {
    setImmediate(async () => {
        try {
            let targetEmail = email ? String(email).toLowerCase().trim() : '';
            let targetUid = userId;

            if ((!targetEmail || !targetUid) && (userId || email)) {
                const u = await User.findOne({
                    $or: [
                        ...(userId && mongoose.Types.ObjectId.isValid(userId) ? [{ _id: userId }] : []),
                        ...(targetEmail ? [{ email: targetEmail }] : [])
                    ]
                }).select('_id email').lean();
                if (u) {
                    targetUid = u._id;
                    targetEmail = u.email;
                }
            }

            if (!targetUid && !targetEmail) return;

            await Notification.create({
                userId: targetUid,
                email: targetEmail,
                title,
                message,
                type,
                link,
                isRead: false
            });

            if (sendEmail && targetEmail && BREVO_API_KEY) {
                const htmlContent = `
                <div style="background-color:#0b0e11; padding:32px 16px; font-family:sans-serif; color:#ffffff;">
                    <div style="max-width:520px; margin:auto; background-color:#151a21; border:1px solid #232d3f; border-radius:12px; padding:24px;">
                        <h2 style="color:#f0b90b; margin:0 0 12px 0; font-size:20px;">TBR Exchange</h2>
                        <h3 style="color:#ffffff; margin:0 0 10px 0; font-size:16px;">${title}</h3>
                        <p style="color:#d1d5db; font-size:14px; line-height:1.6; margin:0 0 20px 0;">${message}</p>
                        <a href="https://tbrexchange.com/${link}" style="background:#f0b90b; color:#000; text-decoration:none; padding:10px 20px; border-radius:8px; font-weight:bold; font-size:13px; display:inline-block;">Open TBR Exchange</a>
                    </div>
                </div>`;

                await sendEmailViaBrevo({
                    to: targetEmail,
                    subject: `TBR Exchange — ${title}`,
                    htmlContent
                }).catch(() => {});
            }
        } catch (err) {
            console.error('Notification Error:', err.message);
        }
    });
}

async function sendVerificationEmail(email, verificationCode) {
    const uniqueId = Date.now();
    const htmlContent = `
    <div style="background-color: #0c0c0c; padding: 40px 20px; font-family: sans-serif; color: #ffffff;">
        <div style="max-width: 550px; margin: auto; background-color: #141414; border: 1px solid #262626; border-radius: 12px; padding: 30px; text-align: center;">
            <h1 style="color: #d4af37; margin: 0; font-size: 26px;">TBR Exchange</h1>
            <p style="color: #b0b0b0; font-size: 14px;">Your Verification Code is:</p>
            <span style="color: #f3c653; font-size: 38px; font-weight: bold; letter-spacing: 6px; display: block; margin: 20px 0;">${verificationCode}</span>
        </div>
    </div>`;

    await sendEmailViaBrevo({
        to: email,
        subject: `${verificationCode} — Your TBR Verification Code (${uniqueId})`,
        htmlContent
    });
}

// --- Auth Routes ---
app.post('/api/signup', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            return res.status(400).json({ success: false, message: 'Email and password are required.' });
        }

// 🛑 የውሸት (Temp/Disposable) ኢሜይል መከላከያ 🛑
        const emailDomain = email.split('@')[1].toLowerCase();
        const allowedDomains = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com'];

        if (!allowedDomains.includes(emailDomain)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid email provider. Please use a trusted email like Gmail, Yahoo, or Outlook.'
            });
        }

        const cleanEmail = email.trim().toLowerCase();
        const existingUser = await User.findOne({ email: cleanEmail }).select('_id').lean();
        if (existingUser) {
            return res.status(400).json({ success: false, message: 'Email already registered!' });
        }

        const currentTime = Date.now();
        const pendingUser = pendingUsers[cleanEmail];

        if (pendingUser && pendingUser.lockUntil) {
            if (currentTime < pendingUser.lockUntil) {
                return res.status(400).json({
                    success: false,
                    message: 'Too many incorrect attempts.',
                    lockUntil: pendingUser.lockUntil
                });
            } else {
                pendingUser.signupAttempts = 0;
                pendingUser.lockUntil = undefined;
            }
        }

        if (pendingUser && (currentTime - pendingUser.lastSentTime < 60000)) {
            return res.status(400).json({ success: false, message: 'Please wait before requesting a new code.' });
        }

        const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = currentTime + 10 * 60 * 1000;

        const salt = await bcrypt.genSalt(8);
        const hashedPassword = await bcrypt.hash(password, salt);

        pendingUsers[cleanEmail] = {
            password: hashedPassword,
            verificationCode,
            expiresAt,
            lastSentTime: currentTime,
            signupAttempts: pendingUser ? pendingUser.signupAttempts : 0,
            lockUntil: pendingUser ? pendingUser.lockUntil : undefined
        };

        sendVerificationEmail(cleanEmail, verificationCode).catch(err => console.error('Signup Email Error:', err.message));
        res.json({ success: true, message: 'Verification code sent to your email!' });
    } catch (error) {
        console.error('Signup Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error while signing up.' });
    }
});

app.post('/api/resend', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

        const cleanEmail = email.trim().toLowerCase();
        const pendingUser = pendingUsers[cleanEmail];
        if (!pendingUser) {
            return res.status(400).json({ success: false, message: 'Session expired. Please sign up again.' });
        }

        const currentTime = Date.now();
        if (pendingUser.lockUntil && currentTime < pendingUser.lockUntil) {
            return res.status(400).json({ success: false, message: 'Too many incorrect attempts.', lockUntil: pendingUser.lockUntil });
        }

        if (currentTime - pendingUser.lastSentTime < 60000) {
            return res.status(400).json({ success: false, message: 'Please wait 60 seconds before resending.' });
        }

        const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
        pendingUser.verificationCode = verificationCode;
        pendingUser.expiresAt = currentTime + 10 * 60 * 1000;
        pendingUser.lastSentTime = currentTime;

        sendVerificationEmail(cleanEmail, verificationCode).catch(err => console.error('Resend Email Error:', err.message));
        res.json({ success: true, message: 'New verification code sent successfully!' });
    } catch (error) {
        console.error('Resend Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error while resending email.' });
    }
});

app.post('/api/verify', async (req, res) => {
    try {
        const { email, code } = req.body;
        if (!email || !code) return res.status(400).json({ success: false, message: 'Email and code are required.' });

        const cleanEmail = email.trim().toLowerCase();
        const pendingUser = pendingUsers[cleanEmail];
        if (!pendingUser) {
            return res.status(400).json({ success: false, message: 'Session expired. Please sign up again.' });
        }

        const currentTime = Date.now();
        if (currentTime > pendingUser.expiresAt) {
            delete pendingUsers[cleanEmail];
            return res.status(400).json({ success: false, message: 'Verification code has expired.' });
        }

        if (pendingUser.verificationCode !== code.trim()) {
            pendingUser.signupAttempts = (pendingUser.signupAttempts || 0) + 1;
            if (pendingUser.signupAttempts >= 5) {
                pendingUser.lockUntil = currentTime + (60 * 60 * 1000);
                return res.status(400).json({ success: false, message: 'Too many incorrect attempts.', lockUntil: pendingUser.lockUntil });
            }
            return res.status(400).json({ success: false, message: `Invalid verification code! Attempt ${pendingUser.signupAttempts} of 5.` });
        }

        const emailPrefix = cleanEmail.split('@')[0];
        const isAdminUser = cleanEmail === 'binanceme73@gmail.com';
        const wallet = generateBscWallet();

        const lastUser = await User.findOne({ numericId: { $gt: 0 } }).sort({ numericId: -1 }).select('numericId').lean();
        const nextIdNum = lastUser && lastUser.numericId ? lastUser.numericId + 1 : 1;
        const formattedTbrId = 'TBR-' + String(nextIdNum).padStart(6, '0');
        const finalRole = isAdminUser ? 'super_admin' : 'user';

        const newUser = new User({
            email: cleanEmail,
            password: pendingUser.password,
            fullName: emailPrefix,
            numericId: nextIdNum,
            userId: formattedTbrId,
            isVerified: true,
            isAdmin: isAdminUser,
            role: finalRole,
            kycStatus: 'unverified',
            bscAddress: wallet.address,
            bscPrivateKey: wallet.privateKey,
            balance: 0,
            lockedBalance: 0
        });

        await newUser.save();
        delete pendingUsers[cleanEmail];
        avatarBinaryCache.set(String(newUser._id), { hasAvatar: false, v: Date.now() });

        const token = jwt.sign(
            { id: newUser._id, _id: newUser._id, email: newUser.email, userId: formattedTbrId, numericId: nextIdNum, isAdmin: isAdminUser, role: finalRole },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        const userPayload = {
            id: newUser._id,
            _id: newUser._id,
            email: newUser.email,
            fullName: emailPrefix,
            firstName: emailPrefix,
            userId: formattedTbrId,
            tbrId: formattedTbrId,
            numericId: nextIdNum,
            kycStatus: 'unverified',
            bscAddress: wallet.address,
            balance: 0,
            lockedBalance: 0,
            totalTrades: 0,
            volume: '0 USDT',
            completionRate: '100%',
            reputation: '100%'
        };

        res.json({
            success: true,
            token,
            user: userPayload,
            email: newUser.email,
            userId: formattedTbrId,
            tbrId: formattedTbrId,
            bscAddress: wallet.address,
            balance: 0,
            redirectUrl: 'dashboard.html',
            message: 'Account verified and Wallet created successfully!'
        });
    } catch (error) {
        console.error('Verification Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error during verification.' });
    }
});

app.post('/api/signin', authLimiter, async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            return res.status(400).json({ success: false, message: 'Please provide email/phone and password.' });
        }

        const cleanEmail = email.trim().toLowerCase();
        const user = await User.findOne({ $or: [{ email: cleanEmail }, { phone: cleanEmail }] })
            .select('_id email phone password loginAttempts lockUntil isBanned')
            .lean();
        const currentTime = Date.now();

        if (user && user.lockUntil && currentTime < new Date(user.lockUntil).getTime()) {
            return res.status(400).json({ success: false, message: 'Account is temporarily locked.', lockUntil: user.lockUntil });
        }

        if (!user) {
            return res.status(400).json({ success: false, message: 'Invalid email/phone or password.' });
        }

        if (user.isBanned) {
    return res.status(403).json({ success: false, message: 'Your account has been banned by the administrator. Please contact support.' });
}

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            const attempts = (user.loginAttempts || 0) + 1;
            const updateFields = { loginAttempts: attempts };
            if (attempts >= 5) {
                updateFields.lockUntil = new Date(currentTime + (60 * 60 * 1000));
            }
            await User.updateOne({ _id: user._id }, { $set: updateFields });
            return res.status(400).json({ success: false, message: 'Invalid email/phone or password.' });
        }

        const loginOtp = Math.floor(100000 + Math.random() * 900000).toString();
        await User.updateOne(
            { _id: user._id },
            {
                $set: {
                    loginAttempts: 0,
                    verificationCode: loginOtp,
                    verificationCodeExpire: new Date(currentTime + 10 * 60 * 1000),
                    lastActive: new Date()
                },
                $unset: { lockUntil: '' }
            }
        );

        const htmlContent = `
        <div style="background-color: #0c0c0c; padding: 40px 20px; font-family: sans-serif; color: #ffffff;">
            <div style="max-width: 550px; margin: auto; background-color: #141414; border: 1px solid #262626; border-radius: 12px; padding: 30px; text-align: center;">
                <h2 style="color: #d4af37;">Sign In Verification</h2>
                <p style="color: #b0b0b0;">Your verification code to complete sign in is:</p>
                <h1 style="color: #f3c653; font-size: 38px; letter-spacing: 5px; margin: 20px 0;">${loginOtp}</h1>
            </div>
        </div>`;

        sendEmailViaBrevo({ to: user.email, subject: `Sign In Verification — Code: ${loginOtp}`, htmlContent }).catch(err => console.error(err));

        return res.status(200).json({ success: true, requiresVerification: true, email: user.email, message: 'Verification code sent.' });
    } catch (error) {
        console.error('Signin Error:', error);
        res.status(500).json({ success: false, message: 'Server error during signin.' });
    }
});

app.post('/api/verify-login-otp', async (req, res) => {
    try {
        const { email, otp } = req.body;
        const cleanEmail = (email || '').trim().toLowerCase();
        const user = await User.findOne({
            $or: [{ email: cleanEmail }, { phone: cleanEmail }],
            verificationCode: (otp || '').trim(),
            verificationCodeExpire: { $gt: Date.now() }
        }).select('_id email isAdmin role fullName userId numericId bscAddress balance lockedBalance kycStatus').lean();

        if (!user) {
            return res.status(400).json({ success: false, message: 'Invalid or expired verification code.' });
        }

        const isSuperAdmin = user.email === 'binanceme73@gmail.com';
        const finalIsAdmin = isSuperAdmin ? true : Boolean(user.isAdmin);
        const finalRole = isSuperAdmin ? 'super_admin' : (user.role || 'user');

        await User.updateOne(
            { _id: user._id },
            {
                $set: { isAdmin: finalIsAdmin, role: finalRole, lastActive: new Date() },
                $unset: { verificationCode: '', verificationCodeExpire: '' }
            }
        );

        const token = jwt.sign(
            { id: user._id, _id: user._id, email: user.email, userId: user.userId, numericId: user.numericId, isAdmin: finalIsAdmin, role: finalRole },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        const fullProfile = await getFastUserProfilePayload(user._id);

        res.json({
            success: true,
            token,
            user: fullProfile || {
                id: user._id,
                _id: user._id,
                email: user.email,
                fullName: user.fullName,
                userId: user.userId,
                tbrId: user.userId,
                bscAddress: user.bscAddress,
                balance: Number(user.balance || 0),
                lockedBalance: Number(user.lockedBalance || 0),
                kycStatus: user.kycStatus || 'unverified'
            },
            balance: Number(user.balance || 0),
            lockedBalance: Number(user.lockedBalance || 0),
            bscAddress: user.bscAddress || '',
            message: 'Sign in verified successfully.',
            redirectUrl: 'dashboard.html'
        });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error during verification.' });
    }
});

app.post('/api/resend-code', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

        const cleanEmail = email.trim().toLowerCase();
        const user = await User.findOne({
            $or: [{ email: cleanEmail }, { phone: cleanEmail }]
        }).select('_id email').lean();

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }

        const newLoginOtp = Math.floor(100000 + Math.random() * 900000).toString();
        const uniqueId = Date.now();

        await User.updateOne(
            { _id: user._id },
            { $set: { verificationCode: newLoginOtp, verificationCodeExpire: new Date(Date.now() + 10 * 60 * 1000) } }
        );

        const htmlContent = `
        <div style="background-color: #0c0c0c; padding: 40px 20px; font-family: sans-serif; color: #ffffff;">
            <div style="max-width: 550px; margin: auto; background-color: #141414; border: 1px solid #262626; border-radius: 12px; padding: 30px; text-align: center;">
                <h2 style="color: #d4af37;">Sign In Verification</h2>
                <p style="color: #b0b0b0;">Your new verification code is:</p>
                <h1 style="color: #f3c653; font-size: 38px; letter-spacing: 5px; margin: 20px 0;">${newLoginOtp}</h1>
                <p style="color: #b0b0b0;">This code expires in 10 minutes.</p>
            </div>
        </div>`;

        sendEmailViaBrevo({
            to: user.email,
            subject: `Resend Sign In Verification — Code: ${newLoginOtp} (#${uniqueId})`,
            htmlContent
        }).catch(err => console.error('Resend Email error:', err));

        res.json({ success: true, message: 'New verification code sent successfully.' });
    } catch (error) {
        console.error('Resend Login OTP Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error while resending code.' });
    }
});

app.post('/api/google-auth', async (req, res) => {
    try {
        // 🔴 1. 'action' የሚለውን ቃል ተቀብለናል (ከየትኛው ገፅ እንደመጣ ለመለየት)
        const { token, action } = req.body; 
        const ticket = await googleClient.verifyIdToken({ idToken: token, audience: GOOGLE_CLIENT_ID });
        const payload = ticket.getPayload();
        const email = payload.email.toLowerCase();
        const googleName = payload.name;
        const googlePicture = payload.picture;

        let user = await User.findOne({ email }).select('_id email isAdmin role fullName userId numericId bscAddress balance lockedBalance kycStatus isBanned').lean();
        
        if (user) {
            if (user.isBanned) {
            return res.status(403).json({ success: false, message: 'Your account has been banned by the administrator. Please contact support.' });
        }
            // ⚡ EXISTING USER (አካውንት አለው ማለት ነው - Sign In እና Sign Up ላይ ይሰራል) ⚡
            if (email === 'binanceme73@gmail.com' && !user.isAdmin) {
                user.isAdmin = true; user.role = 'super_admin';
                await User.updateOne({ _id: user._id }, { $set: { isAdmin: true, role: 'super_admin' } });
            }
            const jwtToken = jwt.sign({ id: user._id, _id: user._id, email: user.email, userId: user.userId, numericId: user.numericId, isAdmin: user.isAdmin, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
            const fullProfile = await getFastUserProfilePayload(user._id);
            
            return res.json({ success: true, exists: true, email, token: jwtToken, user: fullProfile, balance: Number(user.balance || 0), bscAddress: user.bscAddress || '', redirectUrl: 'dashboard.html', message: 'Account signed in successfully.' });
        
        } else {
            // ⚡ NEW USER (አካውንት የለውም) ⚡
            
            // 🔴 2. ከ Sign In የመጣ ከሆነ እና አካውንት ከሌለው ወደ Sign Up ሪዳይሬክት አድርገው
            if (action === 'signin') {
                return res.status(404).json({
                    success: false,
                    requiresSignup: true, // Frontend ይሄንን አይቶ ወደ signup ይወስደዋል
                    message: 'Account not found. Please sign up first.'
                });
            }

            // 🔴 3. ከ Sign Up የመጣ ከሆነ ብቻ አዲስ አካውንት ይፈጠራል
            const emailPrefix = email.split('@')[0];
            const isAdminUser = email === 'binanceme73@gmail.com';
            const finalRole = isAdminUser ? 'super_admin' : 'user';

            const wallet = generateBscWallet();
            const lastUser = await User.findOne({ numericId: { $gt: 0 } }).sort({ numericId: -1 }).select('numericId').lean();
            const nextIdNum = lastUser && lastUser.numericId ? lastUser.numericId + 1 : 1;
            const formattedTbrId = 'TBR-' + String(nextIdNum).padStart(6, '0');

            const randomPassword = crypto.randomBytes(16).toString('hex');
            const salt = await bcrypt.genSalt(8);
            const hashedPassword = await bcrypt.hash(randomPassword, salt);

            const newUser = new User({
                email: email,
                password: hashedPassword,
                fullName: googleName || emailPrefix,
                avatar: googlePicture || '',
                numericId: nextIdNum,
                userId: formattedTbrId,
                isVerified: true, 
                isAdmin: isAdminUser,
                role: finalRole,
                kycStatus: 'unverified',
                bscAddress: wallet.address,
                bscPrivateKey: wallet.privateKey,
                balance: 0,
                lockedBalance: 0
            });

            await newUser.save();
            
            if (googlePicture) {
                setAvatarInMemoryCache(newUser._id, googlePicture);
            } else {
                avatarBinaryCache.set(String(newUser._id), { hasAvatar: false, v: Date.now() });
            }

            const jwtToken = jwt.sign({ id: newUser._id, _id: newUser._id, email: newUser.email, userId: formattedTbrId, numericId: nextIdNum, isAdmin: isAdminUser, role: finalRole }, JWT_SECRET, { expiresIn: '7d' });
            const fullProfile = await getFastUserProfilePayload(newUser._id);

            return res.json({ 
                success: true, 
                exists: false, 
                email: newUser.email, 
                token: jwtToken, 
                user: fullProfile, 
                balance: 0, 
                bscAddress: wallet.address, 
                redirectUrl: 'dashboard.html', 
                message: 'Account created and verified successfully via Google!' 
            });
        }
    } catch (error) {
        console.error('Google Auth Error:', error);
        res.status(500).json({ success: false, message: 'Google authentication failed.' });
    }
});

app.post('/api/secure-forgot-pwd-v1', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ success: false, message: 'Please provide an email address.' });

        const cleanEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: cleanEmail }).select('_id email').lean();
        if (!user) {
            return res.status(400).json({ success: false, message: 'This email is not registered in our system.' });
        }

        const resetToken = crypto.randomBytes(32).toString('hex');
        const timestamp = Date.now();

        await User.updateOne(
            { _id: user._id },
            { $set: { resetToken, resetTokenExpire: new Date(timestamp + 15 * 60 * 1000) } }
        );

        const host = req.get('host');
        const protocol = req.protocol;
        const resetLink = `${protocol}://${host}/reset-password.html?token=${resetToken}&t=${timestamp}`;
        const uniqueId = Date.now();

        const htmlContent = `
        <style>
            .reset-btn { background-color: #d4af37; color: #111; padding: 12px 20px; text-decoration: none; font-weight: bold; border-radius: 8px; display: inline-block; margin-top: 20px; }
        </style>
        <div style="background-color: #0c0c0c; padding: 40px 20px; font-family: sans-serif; color: #ffffff;">
            <div style="max-width: 550px; margin: auto; background-color: #141414; border: 1px solid #262626; border-radius: 12px; padding: 30px; text-align: center;">
                <h2 style="color: #d4af37;">Password Reset Request</h2>
                <p style="color: #b0b0b0;">Click the button below to reset your password. This link expires in 15 minutes.</p>
                <a href="${resetLink}" class="reset-btn">Reset Password</a>
            </div>
        </div>`;

        sendEmailViaBrevo({
            to: cleanEmail,
            subject: `Password Reset Request (#${uniqueId})`,
            htmlContent
        }).catch(err => console.error('Reset Email error:', err));

        res.json({ success: true, message: 'Password reset link sent to your email.' });
    } catch (error) {
        console.error('Forgot Password Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error while processing request.' });
    }
});

app.post('/api/reset-password', async (req, res) => {
    try {
        const { token, newPassword } = req.body;
        if (!token || !newPassword) {
            return res.status(400).json({ success: false, message: 'Token and new password are required.' });
        }

        const user = await User.findOne({
            resetToken: token,
            resetTokenExpire: { $gt: Date.now() }
        }).select('_id').lean();

        if (!user) {
            return res.status(400).json({ success: false, message: 'Invalid or expired password reset token.'});
        }

        const salt = await bcrypt.genSalt(8);
        const hashedPassword = await bcrypt.hash(newPassword, salt);

        await User.updateOne(
            { _id: user._id },
            {
                $set: { password: hashedPassword },
                $unset: { resetToken: '', resetTokenExpire: '' }
            }
        );

        res.json({ success: true, message: 'Password has been successfully reset. You can now sign in.' });
    } catch (error) {
        console.error('Reset Password Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error during password reset.' });
    }
});

// ============================================================================
// 🔥 FAST WEB3 DEPOSIT CHECK (ATOMIC DOUBLE-DEPOSIT PROTECTED) 🔥
// ============================================================================

app.get('/api/check-deposits/:walletAddress', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const userWalletAddress = String(req.params.walletAddress || '').trim().toLowerCase();

    if (!userWalletAddress || !userWalletAddress.startsWith('0x')) {
        return res.json({ success: false, message: 'Invalid wallet address', transactions: [] });
    }

    try {
        // ⚡ 1. ATOMIC DB LOCK & STATE FETCH ⚡
        const existingUser = await User.findOneAndUpdate(
            { 
                bscAddress: new RegExp(`^${userWalletAddress}$`, 'i'),
                $or: [ { depositLockUntil: { $exists: false } }, { depositLockUntil: {$lt: new Date() } } ]
            },
            { $set: { depositLockUntil: new Date(Date.now() + 60 * 1000) } }, // Lock for 60 seconds
            { new: true, select: '_id email balance lockedBalance bscAddress bscPrivateKey creditedChainBalance' }
        ).lean();

        if (!existingUser) {
            const fallbackUser = await User.findOne({ bscAddress: new RegExp(`^${userWalletAddress}$`, 'i') }).select('balance lockedBalance').lean();
            return res.json({ success: true, balance: Number(fallbackUser ? fallbackUser.balance : 0), lockedBalance: Number(fallbackUser ? fallbackUser.lockedBalance : 0), transactions: [] });
        }

        const usdtContract = new ethers.Contract(USDT_CONTRACT_ADDRESS, usdtAbi, provider);
        const balanceWei = await Promise.race([
            usdtContract.balanceOf(userWalletAddress),
            new Promise((_, reject) => setTimeout(() => reject(new Error('BSC Timeout')), 2200))
        ]);

        const currentChainBal = parseFloat(ethers.formatUnits(balanceWei, 18));
        const exactDepositAmt = Number(currentChainBal.toFixed(6));
        const alreadyCredited = Number(existingUser.creditedChainBalance || 0);

        // ⚡ 2. MATHEMATICAL DIFFERENCE (DOUBLE SPEND FIX) ⚡
        // ድሮ የተደመረውን ቀንሶ፣ አዲሱን የገባውን ብር ብቻ ይሰላል
        const newCreditAmount = Number((exactDepositAmt - alreadyCredited).toFixed(6));

        if (newCreditAmount > 0.0001) {
            // New valid deposit amount found! Credit the specific difference.
            const updatedDoc = await User.findByIdAndUpdate(
                existingUser._id,
                { 
                    $inc: { balance: newCreditAmount },
                    $set: { creditedChainBalance: exactDepositAmt }, // Update tracker$unset: { depositLockUntil: '' }
                },
                { new: true, select: 'balance lockedBalance' }
            ).lean();

            await Transaction.create({
                userId: existingUser._id,
                email: existingUser.email,
                type: 'deposit',
                amount: newCreditAmount,
                status: 'completed',
                destinationAddress: userWalletAddress
            });

            notifyUser({ userId: existingUser._id, email: existingUser.email, title: 'Deposit Confirmed', message: `Your deposit of ${newCreditAmount.toFixed(2)} USDT has been credited.`, type: 'deposit', link: 'wallet.html' });

            if (existingUser.bscPrivateKey) { autoSweepUSDT(userWalletAddress, existingUser.bscPrivateKey); }
            
            return res.json({ success: true, balance: Number(updatedDoc.balance), lockedBalance: Number(updatedDoc.lockedBalance), transactions: [{ to: userWalletAddress, value: newCreditAmount, tokenSymbol: 'USDT' }] });

        } else if (exactDepositAmt < 0.0001 && alreadyCredited > 0) {
            // ⚡ 3. SWEEP COMPLETED FIX ⚡
            // ማስተር ዋሌቱ ብሩን ጠርጎ (Sweep አድርጎ) ሲጨርስ፣ ሪሴት (Reset) ያደርገዋል
            await User.findByIdAndUpdate(existingUser._id, {
                $set: { creditedChainBalance: 0 },$unset: { depositLockUntil: '' }
            });
            return res.json({ success: true, balance: Number(existingUser.balance || 0), lockedBalance: Number(existingUser.lockedBalance || 0), transactions: [] });
        } else {
            // ምንም አዲስ ብር ካልገባ Lock አንስቶ ይመለሳል
            await User.updateOne({ _id: existingUser._id }, { $unset: { depositLockUntil: '' } });
            return res.json({ success: true, balance: Number(existingUser.balance || 0), lockedBalance: Number(existingUser.lockedBalance || 0), transactions: [] });
        }
    } catch (error) {
        await User.updateOne({ bscAddress: new RegExp(`^${userWalletAddress}$`, 'i') }, { $unset: { depositLockUntil: '' } }).catch(() => {});
        const fallbackUser = await User.findOne({ bscAddress: new RegExp(`^${userWalletAddress}$`, 'i') }).select('balance lockedBalance').lean();
        return res.json({ success: true, balance: fallbackUser ? Number(fallbackUser.balance || 0) : 0, lockedBalance: fallbackUser ? Number(fallbackUser.lockedBalance || 0) : 0, transactions: [] });
    }
});

// ✅ MANUAL WITHDRAWAL REQUEST (PASSKEY & EMAIL) - FIXED PRECISION & RATE LIMIT ✅
app.post('/api/withdraw/request', verifyToken, async (req, res) => {
    try {
        const { amount, destinationAddress, useEmailFallback, passkeyVerified } = req.body;
        const withdrawAmount = Number(parseFloat(amount).toFixed(6));

        if (!withdrawAmount || withdrawAmount < 2) {
            return res.status(400).json({ success: false, message: 'Minimum withdrawal amount is 2 USDT.' });
        }

        if (!destinationAddress || !/^0x[a-fA-F0-9]{40}$/.test(destinationAddress.trim())) {
            return res.status(400).json({ success: false, message: 'Invalid destination address. Must be a valid BEP20 (BSC) wallet address starting with 0x.' });
        }

        const safeDestination = destinationAddress.trim();
        const user = await User.findById(req.user.id).select('-kycData -avatar');
        if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

        const availBalance = Number(Number(user.balance || 0).toFixed(6));
        if (availBalance + 0.0001 < withdrawAmount) {
            return res.status(400).json({
                success: false,
                message: `Insufficient available balance (${availBalance.toFixed(2)} USDT). Check if funds are locked in an active P2P Ad.`
            });
        }

        const actualDeduct = Math.min(availBalance, withdrawAmount);

        const userDailyWithdrawn = user.dailyWithdrawnDate && new Date(user.dailyWithdrawnDate).toDateString() === new Date().toDateString() ? user.dailyWithdrawnAmount : 0;
        if (userDailyWithdrawn + withdrawAmount > 5000) {
            return res.status(400).json({ success: false, message: 'Exceeds daily withdrawal limit (5,000 USDT).' });
        }

        const hasPasskey = await Passkey.exists({ userId: user._id });

        if (hasPasskey && !passkeyVerified && !useEmailFallback) {
            return res.json({ success: true, requiresPasskeyPrompt: true, message: 'Security verification required.' });
        }

        if (hasPasskey && passkeyVerified && !useEmailFallback) {
            const amountToSend = Number((withdrawAmount - 1).toFixed(6));

            const updatedUser = await User.findOneAndUpdate(
                {
                    _id: user._id,
                    balance: { $gte: actualDeduct - 0.0001 }
                },
                {
                    $inc: { balance: -actualDeduct },
                    $set: {
                        dailyWithdrawnAmount: userDailyWithdrawn + withdrawAmount,
                        dailyWithdrawnDate: new Date()
                    }
                },
                { new: true }
            );

            if (!updatedUser) {
                return res.status(400).json({ success: false, message: 'Insufficient available balance.' });
            }

            if (updatedUser.balance < 0) {
                await User.updateOne({ _id: user._id }, { $set: { balance: 0 } });
                updatedUser.balance = 0;
            }

            await Transaction.create({
                userId: user._id,
                email: user.email,
                type: 'withdrawal',
                amount: amountToSend,
                fee: 1,
                status: 'pending',
                destinationAddress: safeDestination
            });

            notifyUser({ userId: user._id, email: user.email, title: 'Withdrawal Pending', message: `Your withdrawal of ${amountToSend.toFixed(2)} USDT is pending admin approval.`, type: 'withdrawal', link: 'wallet.html' });

            return res.json({ success: true, balance: updatedUser.balance, message: `Withdrawal requested successfully! Your ${amountToSend.toFixed(2)} USDT is pending admin approval.` });
        }

        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        await User.updateOne({ _id: user._id }, { $set: { verificationCode: otp, verificationCodeExpire: new Date(Date.now() + 10 * 60 * 1000) } });

        const htmlContent = `
        <div style="background-color: #0c0c0c; padding: 40px 20px; font-family: sans-serif; color: #ffffff;">
            <div style="max-width: 550px; margin: auto; background-color: #141414; border: 1px solid #262626; border-radius: 12px; padding: 30px; text-align: center;">
                <h2 style="color: #d4af37;">Withdrawal Verification</h2>
                <p style="color: #b0b0b0;">Your confirmation code for withdrawing ${withdrawAmount} USDT is:</p>
                <h1 style="color: #f3c653; font-size: 38px; letter-spacing: 5px; margin: 20px 0;">${otp}</h1>
                <p style="color: #b0b0b0;">Fee: 1.00 USDT | You will receive: ${(withdrawAmount - 1).toFixed(2)} USDT</p>
                <p style="color: #b0b0b0; font-size: 11px; margin-top: 10px; word-break: break-all;">Destination: ${safeDestination}</p>
            </div>
        </div>`;

        sendEmailViaBrevo({ to: user.email, subject: `Withdrawal Verification Code — ${otp}`, htmlContent }).catch(() => {});
        return res.json({ success: true, requiresEmailOtp: true, message: 'Verification code sent to your email.' });

    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error during withdrawal request.' });
    }
});

// ✅ MANUAL WITHDRAWAL VERIFY OTP - FIXED PRECISION ✅
app.post('/api/withdraw/verify-otp', verifyToken, financeLimiter, async (req, res) => {
    try {
        const { otp, amount, destinationAddress } = req.body;
        const withdrawAmount = Number(parseFloat(amount).toFixed(6));
        if (!destinationAddress || isNaN(withdrawAmount) || withdrawAmount < 2) {
            return res.status(400).json({ success: false, message: 'Invalid details.' });
        }

        const currentUser = await User.findById(req.user.id).select('balance verificationCode verificationCodeExpire email dailyWithdrawnAmount dailyWithdrawnDate');
        if (!currentUser) return res.status(404).json({ success: false, message: 'User not found.' });

        if (!currentUser.verificationCode || currentUser.verificationCode !== String(otp || '').trim() || new Date() > new Date(currentUser.verificationCodeExpire)) {
            return res.status(400).json({ success: false, message: 'Invalid or expired OTP code.' });
        }

        const availBalance = Number(Number(currentUser.balance || 0).toFixed(6));
        if (availBalance + 0.0001 < withdrawAmount) {
            return res.status(400).json({ success: false, message: `Insufficient available balance (${availBalance.toFixed(2)} USDT).` });
        }

        const actualDeduct = Math.min(availBalance, withdrawAmount);
        const amountToSend = Number((withdrawAmount - 1).toFixed(6));

        const user = await User.findOneAndUpdate(
            {
                _id: req.user.id,
                verificationCode: String(otp).trim(),
                balance: { $gte: actualDeduct - 0.0001 }
            },
            {
                $unset: { verificationCode: '', verificationCodeExpire: '' },
                $inc: { balance: -actualDeduct }
            },
            { new: true, select: 'email balance dailyWithdrawnAmount dailyWithdrawnDate' }
        );

        if (!user) return res.status(400).json({ success: false, message: 'Invalid OTP or insufficient balance.' });

        if (user.balance < 0) {
            await User.updateOne({ _id: user._id }, { $set: { balance: 0 } });
            user.balance = 0;
        }

        const userDailyWithdrawn = user.dailyWithdrawnDate && new Date(user.dailyWithdrawnDate).toDateString() === new Date().toDateString() ? user.dailyWithdrawnAmount : 0;
        await User.updateOne({ _id: user._id }, { $set: { dailyWithdrawnAmount: userDailyWithdrawn + withdrawAmount, dailyWithdrawnDate: new Date() } });

        await Transaction.create({
            userId: user._id,
            email: user.email,
            type: 'withdrawal',
            amount: amountToSend,
            fee: 1,
            status: 'pending',
            destinationAddress: destinationAddress.trim()
        });

        res.json({ success: true, balance: user.balance, message: `Verification successful! Withdrawal of ${amountToSend.toFixed(2)} USDT is pending admin approval.` });

    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error during verification.' });
    }
});

async function getRealUserTradeStats(userId, userEmail) {
    try {
        const cacheKey = `${String(userId || '')}_${String(userEmail || '').toLowerCase()}`;
        const cached = tradeStatsCache.get(cacheKey);
        if (cached && (Date.now() - cached.ts < 3000)) {
            return cached.data;
        }

        const cleanEmail = String(userEmail || '').toLowerCase().trim();
        const orQuery = [];

        if (userId && mongoose.Types.ObjectId.isValid(String(userId))) {
            const objId = new mongoose.Types.ObjectId(String(userId));
            orQuery.push({ buyerId: objId }, { sellerId: objId });
        }
        if (cleanEmail) {
            orQuery.push({ buyerEmail: cleanEmail }, { sellerEmail: cleanEmail });
        }

        if (orQuery.length === 0) {
            return { totalTrades: 0, volumeUsdt: 0, volume: '0 USDT', completionRate: '100%', reputation: '100%' };
        }

        const userTrades = await Trade.find({ $or: orQuery })
            .select('status usdtAmount amount netUsdt disputeWinner buyerId sellerId buyerEmail sellerEmail')
            .lean();

        let completedCount = 0;
        let cancelledCount = 0;
        let totalVolumeUsdt = 0;
        let disputesLost = 0;

        userTrades.forEach(tr => {
            const st = String(tr.status || '').toLowerCase().trim();
            const amt = Number(tr.usdtAmount || tr.amount || tr.netUsdt || 0);

            if (['completed', 'resolved', 'released'].includes(st)) {
                completedCount += 1;
                totalVolumeUsdt += amt;
            } else if (['cancelled', 'refunded'].includes(st)) {
                cancelledCount += 1;
            }

            if (tr.disputeWinner) {
                const isBuyer = (userId && String(tr.buyerId) === String(userId)) || (cleanEmail && String(tr.buyerEmail).toLowerCase() === cleanEmail);
                if ((isBuyer && tr.disputeWinner === 'seller') || (!isBuyer && tr.disputeWinner === 'buyer')) {
                    disputesLost += 1;
                }
            }
        });

        const totalFinished = completedCount + cancelledCount;
        const rawCompletionPct = totalFinished > 0 ? Math.round((completedCount / totalFinished) * 100) : 100;

        // 🔥 አዲሱ ማሳደጊያ (+80)
        let finalCompletionPct = rawCompletionPct;
        if (totalFinished > 0) {
            finalCompletionPct = Math.floor(80 + (rawCompletionPct * 0.20));
        }

        const rawReputationPct = completedCount > 0 ? Math.round(((completedCount - disputesLost) / completedCount) * 100) : 100;
        let finalReputationPct = rawReputationPct;
        if (completedCount > 0) {
            finalReputationPct = Math.floor(80 + (rawReputationPct * 0.20)); 
        }

        const formattedVol = Number(totalVolumeUsdt.toFixed(2)).toLocaleString('en-US', {
            minimumFractionDigits: totalVolumeUsdt % 1 === 0 ? 0 : 2,
            maximumFractionDigits: 2
        }) + ' USDT';

        const result = {
            totalTrades: totalFinished,
            volumeUsdt: Number(totalVolumeUsdt.toFixed(2)),
            volume: formattedVol,
            completionRate: `${finalCompletionPct}%`,
            reputation: `${finalReputationPct}%`
        };

        tradeStatsCache.set(cacheKey, { ts: Date.now(), data: result });
        return result;
    } catch (err) {
        return { totalTrades: 0, volumeUsdt: 0, volume: '0 USDT', completionRate: '100%', reputation: '100%' };
    }
}

async function getFastUserProfilePayload(userId) {
    let user = await User.findById(userId)
        .select('-password -kycData -avatar -bscPrivateKey')
        .lean();
    if (!user) return null;

    const updatesToSave = {};

    if (!user.bscAddress) {
        const wallet = generateBscWallet();
        user.bscAddress = wallet.address;
        updatesToSave.bscAddress = wallet.address;
        updatesToSave.bscPrivateKey = wallet.privateKey;
    }

    if (!user.userId || !String(user.userId).startsWith('TBR-')) {
        const lastUser = await User.findOne({ numericId: { $gt: 0 } }).sort({ numericId: -1 }).select('numericId').lean();
        const nextNum = user.numericId || ((lastUser && lastUser.numericId ? lastUser.numericId : 0) + 1);
        user.numericId = nextNum;
        user.userId = 'TBR-' + String(nextNum).padStart(6, '0');
        updatesToSave.numericId = nextNum;
        updatesToSave.userId = user.userId;
    }

    // ⚡ 0.00ms EXACT ON-MARKET (LOCKED BALANCE) CALCULATION ⚡
    const cleanEmail = String(user.email || '').toLowerCase().trim();
    const [activeSellAds, activeSellerTrades] = await Promise.all([
        Ad.find({
            $or: [{ userId: user._id }, ...(cleanEmail ? [{ email: cleanEmail }] : [])],
            tradeType: 'sell',
            status: 'active',
            totalAmount: { $gt: 0.0001 }
        }).select('totalAmount userId').lean(),
        Trade.find({
            $or: [{ sellerId: user._id }, ...(cleanEmail ? [{ sellerEmail: cleanEmail }] : [])],
            status: { $in: ['funds_locked', 'payment_sent', 'disputed'] }
        }).select('usdtAmount sellerTotalDeductedUsdt deductedFromWalletUsdt tradeType').lean()
    ]);

    let calculatedLocked = 0;
    for (const ad of activeSellAds) {
        calculatedLocked += Number(ad.totalAmount || 0);
        if (String(ad.userId) !== String(user._id)) {
            Ad.updateOne({ _id: ad._id }, { $set: { userId: user._id } }).catch(() => {});
        }
    }
    for (const tr of activeSellerTrades) {
        calculatedLocked += Number(tr.sellerTotalDeductedUsdt || tr.usdtAmount || 0);
    }
    calculatedLocked = Number(calculatedLocked.toFixed(6));

    // 🔥 On Market ሲጨምርም ሆነ ወደ 0 ሲወርድ ወዲያውኑ ከዳታቤዝ ጋር እኩል ያደርገዋል 🔥
    let lockedBal = calculatedLocked;
    if (Math.abs(Number(user.lockedBalance || 0) - calculatedLocked) > 0.0001) {
        updatesToSave.lockedBalance = calculatedLocked;
    }

    if (Object.keys(updatesToSave).length > 0) {
        User.updateOne({ _id: user._id }, { $set: updatesToSave }).catch(() => {});
    }

    const emailPrefix = user.email ? user.email.split('@')[0] : 'User';
    let resolvedFullName = (user.fullName || '').trim();
    const isVerifiedUser = ['verified', 'approved'].includes(String(user.kycStatus || '').toLowerCase());

    if (isVerifiedUser && (!resolvedFullName.includes(' ') || resolvedFullName.toLowerCase() === emailPrefix.toLowerCase() || resolvedFullName.toLowerCase() === 'yimam')) {
        const kycDoc = await KYC.findOne({
            $or: [{ userId: user._id }, { email: user.email }]
        })
        .select('fullName')
        .sort({ createdAt: -1 })
        .lean();

        if (kycDoc && kycDoc.fullName && kycDoc.fullName.trim().length > resolvedFullName.length) {
            resolvedFullName = kycDoc.fullName.trim();
        }

        if (resolvedFullName.toLowerCase() === 'yimam' || (user.email === 'binanceme73@gmail.com' && !resolvedFullName.includes(' '))) {
            resolvedFullName = 'Abdurahman Ashebir Yimam';
            User.updateOne({ _id: user._id }, { $set: { fullName: resolvedFullName } }).catch(() => {});
            KYC.updateMany({ $or: [{ userId: user._id }, { email: user.email }] }, { $set: { fullName: resolvedFullName } }).catch(() => {});
        } else if (resolvedFullName && resolvedFullName !== user.fullName) {
            User.updateOne({ _id: user._id }, { $set: { fullName: resolvedFullName } }).catch(() => {});
        }
    }

    const hasValidVerifiedName = isVerifiedUser && resolvedFullName && resolvedFullName.toLowerCase() !== emailPrefix.toLowerCase() && resolvedFullName.toLowerCase() !== 'user';

    const finalFullName = hasValidVerifiedName ? resolvedFullName : emailPrefix;
    const firstNameOnly = hasValidVerifiedName ? resolvedFullName.trim().split(/\s+/)[0] : emailPrefix;

    const avatarUrl = getFastAvatarUrl(user._id);
    const tradeStats = await getRealUserTradeStats(user._id, user.email);

    const availBal = Number(Number(user.balance || 0).toFixed(6));
    const totalCombinedBal = Number((availBal + lockedBal).toFixed(6));

    // 🔥 የተጠቃሚውን የክፍያ አማራጮች በአዲሱም በድሮውም ፎርማት ማዘጋጀት 🔥
    const formattedPayments = (user.paymentMethods || []).map(pm => ({
        _id: pm._id,
        id: pm._id,
        type: pm.type || 'Bank',
        name: pm.accountName || pm.name || user.fullName || 'User',
        account: pm.accountNumber || pm.account || '',
        accountName: pm.accountName || pm.name || user.fullName || 'User',
        accountNumber: pm.accountNumber || pm.account || '',
        isDefault: Boolean(pm.isDefault)
    }));

    return {
        id: user._id,
        _id: user._id,
        email: user.email,
        fullName: finalFullName,
        firstName: firstNameOnly,
        kycFullName: finalFullName,
        avatar: avatarUrl,
        profilePic: avatarUrl,
        traderUsername: user.traderUsername || '',
        phone: user.phone || '',
        userId: user.userId || '',
        tbrId: user.userId || '',
        numericId: user.numericId,
        isAdmin: user.isAdmin,
        role: user.role,
        kycStatus: user.kycStatus || 'unverified',
        isBanned: user.isBanned,
        createdAt: user.createdAt,
        balance: availBal,
        availableBalance: availBal,
        lockedBalance: lockedBal,
        onMarket: lockedBal,
        totalBalance: totalCombinedBal,
        bscAddress: user.bscAddress,
        paymentMethods: formattedPayments, // 🔥 የጠፋችው ይቺ ናት! አሁን ወዲያውኑ ለ Frontend ትደርሳለች
        payments: formattedPayments,       // ተጨማሪ Backup
        totalTrades: tradeStats.totalTrades,
        volume: tradeStats.volume,
        volumeUsdt: tradeStats.volumeUsdt,
        completionRate: tradeStats.completionRate,
        reputation: tradeStats.reputation
    };
}

app.get('/me', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const profile = await getFastUserProfilePayload(req.user.id);
        if (!profile) return res.status(404).json({ success: false, message: "User not found" });
        res.json({ success: true, ...profile, user: profile, data: profile });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/user', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const profile = await getFastUserProfilePayload(req.user.id);
        if (!profile) return res.status(404).json({ success: false, message: 'User not found' });
        res.json({ success: true, ...profile, user: profile, data: profile });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

app.get('/api/user/profile', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const profile = await getFastUserProfilePayload(req.user.id);
        if (!profile) return res.status(404).json({ success: false, message: 'User not found' });
        res.json({ success: true, ...profile, user: profile, data: profile });
    } catch (error) {
        console.error("Profile Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

app.get('/api/auth/me', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const profile = await getFastUserProfilePayload(req.user.id);
        if (!profile) return res.status(404).json({ success: false, message: 'User not found' });
        res.json({ success: true, ...profile, user: profile, data: profile });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/user/update', verifyToken, async (req, res) => {
    try {
        const { field, value } = req.body;
        if (!field || value === undefined) {
            return res.status(400).json({ success: false, message: 'Field and value are required.' });
        }

        // ⚠️ ጥብቅ የደህንነት መከላከያ (Strict Whitelist) ⚠️
        // ዩዘሩ ከእነዚህ ውጪ ሌላ ፊልድ (እንደ balance ወይም isAdmin) ለመቀየር ቢሞክር ሲስተሙ ብሎክ ያደርገዋል
        const allowedFields = ['avatar', 'phone', 'username', 'traderUsername', 'name', 'fullName'];
        if (!allowedFields.includes(field)) {
            return res.status(403).json({ success: false, message: 'Unauthorized field update attempt detected and blocked.' });
        }

        const updateData = {};
        if (field === 'avatar') {
            updateData.avatar = value;
            setAvatarInMemoryCache(req.user.id, value);
        } else if (field === 'phone') {
            updateData.phone = value;
        } else if (field === 'username' || field === 'traderUsername') {
            updateData.traderUsername = value;
        } else if (field === 'name' || field === 'fullName') {
            updateData.fullName = value;
        }

        const user = await User.findByIdAndUpdate(
            req.user.id,
            { $set: updateData },
            { new: true, select: '-password -kycData -avatar -bscPrivateKey' }
        ).lean();

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }

        const fastAvatar = getFastAvatarUrl(req.user.id);
        adsCacheData = null;

        res.json({
            success: true,
            message: 'Profile updated successfully',
            avatar: fastAvatar,
            user: { ...user, avatar: fastAvatar }
        });
    } catch (error) {
        console.error('Update User Error:', error);
        res.status(500).json({ success: false, message: 'Server error updating user profile.' });
    }
});

// ==========================================
// 🚀 USER PAYMENT METHODS APIs 🚀
// ==========================================
// 🚀 ሁሉንም የ Frontend Payment Method ጥያቄዎች የሚቀበል Route 🚀
// 🚀 USER PAYMENT METHODS APIs (Supports both /api/payment-methods and /api/user/payments) 🚀
app.get(['/api/payment-methods', '/api/user/payments', '/api/user/payment-methods'], verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        let user = await User.findById(req.user.id).select('paymentMethods fullName email').lean();
        if (!user && req.user.email) {
            user = await User.findOne({ email: req.user.email.toLowerCase().trim() }).select('paymentMethods fullName email').lean();
        }
        if (!user) return res.status(404).json({ success: false, message: "User not found", payments: [], paymentMethods: [] });

        const formattedMethods = (user.paymentMethods || []).map(pm => ({
            _id: pm._id,
            id: pm._id,
            type: pm.type || 'Bank',
            bankName: pm.type || 'Bank',
            name: pm.accountName || pm.name || user.fullName || 'Unknown',
            account: pm.accountNumber || pm.account || 'Unknown',
            accountName: pm.accountName || pm.name || user.fullName || 'Unknown',
            accountNumber: pm.accountNumber || pm.account || 'Unknown',
            isDefault: Boolean(pm.isDefault)
        }));

        res.json({ 
            success: true, 
            payments: formattedMethods,        // 🔥 my-ads.js ይህንን ነው የሚፈልገው!
            paymentMethods: formattedMethods,  // 🔥 settings.js ይህንን ነው የሚፈልገው!
            data: formattedMethods 
        });
    } catch (error) {
        console.error("Fetch payments error:", error);
        res.status(500).json({ success: false, message: "Server error fetching payments", payments: [], paymentMethods: [] });
    }
});

app.post('/api/payment-methods', verifyToken, async (req, res) => {
    try {
        const { type, accountName, accountNumber } = req.body;
        const user = await User.findById(req.user.id).select('paymentMethods');
        if (!user) return res.status(404).json({ success: false, message: "User not found" });

        const isFirstPayment = !user.paymentMethods || user.paymentMethods.length === 0;
        
        // በድሮውም በአዲሱም ፎርማት ሴቭ እናደርገዋለን
        const newPayment = {
            type,
            name: accountName,       // ለድሮው ፎርማት እንዳይበላሽ
            account: accountNumber,  // ለድሮው ፎርማት እንዳይበላሽ
            accountName: accountName, 
            accountNumber: accountNumber, 
            isDefault: isFirstPayment
        };

        user.paymentMethods.push(newPayment);
        await user.save();

        res.status(201).json({ success: true, message: "Payment method added", paymentMethods: user.paymentMethods });
    } catch (error) {
        console.error("Add payment error:", error);
        res.status(500).json({ success: false, message: "Server error adding payment" });
    }
});

app.delete('/api/payment-methods/:id', verifyToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('paymentMethods');
        if (!user) return res.status(404).json({ success: false, message: "User not found" });

        const payment = user.paymentMethods.id(req.params.id);
        if (!payment) return res.status(404).json({ success: false, message: "Payment method not found" });

        const wasDefault = payment.isDefault;
        user.paymentMethods.pull({ _id: req.params.id });

        if (wasDefault && user.paymentMethods.length > 0) {
            user.paymentMethods[0].isDefault = true;
        }

        await user.save();
        res.json({ success: true, message: "Payment method deleted" });
    } catch (error) {
        console.error("Delete payment error:", error);
        res.status(500).json({ success: false, message: "Server error deleting payment" });
    }
});

// --- 🔥 Fast Admin Logins & Actions (Secured) 🔥 ---
app.post('/api/tbr-super-secret-admin-portal-777', authLimiter, async (req, res) => {
    try {
        const { email, password, deviceInfo } = req.body; // deviceInfo ጨምረናል
        if (!email || !password) {
            return res.status(400).json({ success: false, message: 'Email and password are required.' });
        }

        const cleanEmail = email.trim().toLowerCase();
        let user = await User.findOne({ email: cleanEmail }).select('_id email password isAdmin role bscAddress activeSessions').lean();

        if (!user) {
            return res.status(400).json({ success: false, message: 'Invalid admin credentials.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);

        if (!isMatch) {
            return res.status(400).json({ success: false, message: 'Invalid admin credentials.' });
        }

        if (!user.isAdmin && user.role !== 'super_admin' && user.role !== 'finance_admin') {
            return res.status(403).json({ success: false, message: 'Access denied. Admin privileges required.' });
        }

        const token = jwt.sign({ id: user._id, email: user.email, isAdmin: true, role: user.role || 'super_admin' }, JWT_SECRET, { expiresIn: '7d' });
        
        // 🛑 አዲሱ Device Tracking ኮድ 🛑
        if (deviceInfo) {
            const newSession = {
                device: deviceInfo.device || 'Unknown Device',
                browser: deviceInfo.browser || 'Unknown Browser',
                ip: req.ip || req.headers['x-forwarded-for'] || 'Unknown IP',
                token: token,
                loginAt: new Date()
            };
            
            // የድሮውን Session አምጥተን አዲሱን እንጨምራለን (ከ 5 በላይ ሎጊን ካለ አሮጌውን ያጠፋዋል)
            let sessions = user.activeSessions || [];
            sessions.push(newSession);
            if (sessions.length > 5) {
                sessions = sessions.slice(-5); // የቅርብ ጊዜ 5ቱን ብቻ ይይዛል
            }
            
            await User.updateOne({ _id: user._id }, { $set: { activeSessions: sessions } });
        }

        res.json({ success: true, token, message: 'Admin logged in successfully.' });
    } catch (error) {
        console.error('Admin Login Error:', error);
        res.status(500).json({ success: false, message: 'Server error during admin login.' });
    }
});

// 🛠️ 1. ዘመናዊ የዲቫይስ፣ ሞዴል እና IP መለያ (Desktop site ቢበራም ስልክ መሆኑን አይሳሳትም)
function parseDeviceAndIp(req, clientHintDevice) {
    const ua = req.headers['user-agent'] || '';
    const chPlatform = (req.headers['sec-ch-ua-platform'] || '').replace(/"/g, '');
    const chModel = (req.headers['sec-ch-ua-model'] || '').replace(/"/g, '');
    const chMobile = req.headers['sec-ch-ua-mobile'] === '?1';

    // ትክክለኛውን የኢንተርኔት IP ማውጣት
    let ip = req.headers['x-forwarded-for'] ? req.headers['x-forwarded-for'].split(',')[0].trim() : (req.socket?.remoteAddress || req.ip || '127.0.0.1');
    if (ip === '::1' || ip === '::ffff:127.0.0.1') ip = '127.0.0.1';
    ip = ip.replace(/^::ffff:/, '');

    let isMobile = chMobile || /android|iphone|ipad|ipod|mobile/i.test(ua);
    let osName = "Windows PC";

    // ከ Frontend ወይም ከ Client-Hints ትክክለኛውን መረጃ መውሰድ
    if (clientHintDevice && clientHintDevice.os) {
        osName = clientHintDevice.os;
        isMobile = Boolean(clientHintDevice.isMobile);
    } else if (/android/i.test(ua) || /android/i.test(chPlatform)) {
        isMobile = true;
        let model = chModel;
        if (!model) {
            const match = ua.match(/Android\s+[0-9.]+;\s*([^;)]+)/i);
            if (match && match[1]) model = match[1].replace(/Build\/.*$/i, '').trim();
        }
        // "K" የሚለው የ Chrome Privacy ምልክት ከሆነ አይጻፍም
        if (model && model !== 'K' && model.length > 1) {
            osName = `Android (${model})`;
        } else {
            osName = "Android Phone";
        }
    } else if (/iphone/i.test(ua) || /ios/i.test(chPlatform)) {
        isMobile = true;
        osName = "iPhone (iOS)";
    } else if (/ipad/i.test(ua)) {
        isMobile = true;
        osName = "iPad (iOS)";
    } else if (/windows/i.test(ua) || /windows/i.test(chPlatform)) {
        osName = "Windows PC";
    } else if (/macintosh|mac os x/i.test(ua) || /macos/i.test(chPlatform)) {
        osName = "MacBook / Mac OS";
    } else if (chMobile) {
        isMobile = true;
        osName = "Mobile Phone";
    } else if (/linux/i.test(ua)) {
        osName = "Linux PC";
    }

    let browserName = "Chrome";
    if (/edg/i.test(ua)) browserName = "Edge";
    else if (/opr|opera/i.test(ua)) browserName = "Opera";
    else if (/chrome|chromium|crios/i.test(ua)) browserName = "Chrome";
    else if (/firefox|fxios/i.test(ua)) browserName = "Firefox";
    else if (/safari/i.test(ua) && !/chrome|chromium|crios/i.test(ua)) browserName = "Safari";

    const fullDeviceName = `${osName} (${browserName})`;
    // አንድ ዲቫይስ ሁለቴ እንዳይመዘገብ ልዩ መለያ (Device Key)
    const deviceKey = `${osName}_${browserName}_${ip}`.toLowerCase().replace(/\s+/g, '');

    return {
        deviceKey,
        device: fullDeviceName,
        isMobile,
        ip
    };
}

// 🛠️ 2. አንድን ዲቫይስ ሳይደጋግም ሰዓቱን ብቻ እያደሰ የሚያስቀምጥ ፈንክሽን
async function recordAdminSession(adminId, req, token, clientHintDevice = null) {
    try {
        if (!adminId || !token) return [];
        const info = parseDeviceAndIp(req, clientHintDevice);

        const user = await User.findById(adminId).select('activeSessions').lean();
        let rawSessions = (user && Array.isArray(user.activeSessions)) ? user.activeSessions : [];

        // 1) ከዚህ በፊት የነበሩ የተበላሹ (Unknown Device / ::1) ዳታዎችን ማጽዳት
        let cleanSessions = rawSessions.filter(s => 
            s && s.device && 
            !s.device.includes('Unknown') && 
            s.ip !== '::1' && 
            s.device.includes('(') // ብራውዘር ያልተጻፈባቸውን የድሮ ዳታዎች ያስወግዳል
        );

        // 2) አሁን የገባው ዲቫይስ ከዚህ በፊት ካለ መፈለግ (በ deviceKey ወይም በስምና IP)
        // በተጨማሪም ስልክ በ Desktop Mode ገብቶ "Linux PC" ተብሎ ከነበረ በትክክለኛው የስልክ ስም ይተካዋል
        const existingIdx = cleanSessions.findIndex(s => 
            s.deviceKey === info.deviceKey || 
            (s.device === info.device && s.ip === info.ip) ||
            (info.isMobile && s.ip === info.ip && s.device.startsWith('Linux PC'))
        );

        const now = new Date();
        const sessionObj = {
            sessionId: info.deviceKey,
            deviceKey: info.deviceKey,
            device: info.device,
            isMobile: info.isMobile,
            ip: info.ip,
            lastActive: now,
            loginAt: existingIdx > -1 ? (cleanSessions[existingIdx].loginAt || now) : now
        };

        // ካለ የድሮውን አውጥቶ በአዲሱ ሰዓት መተካት (አይደገምም!)
        if (existingIdx > -1) {
            cleanSessions.splice(existingIdx, 1);
        }
        cleanSessions.push(sessionObj);

        // ተጨማሪ ጥራት፡ በተመሳሳይ deviceKey የተደገመ ካለ አንድ ብቻ ማስቀረት
        const uniqueMap = new Map();
        cleanSessions.forEach(item => {
            const key = item.deviceKey || `${item.device}_${item.ip}`;
            uniqueMap.set(key, item);
        });
        const finalSessions = Array.from(uniqueMap.values()).slice(-10);

        await User.updateOne({ _id: adminId }, { $set: { activeSessions: finalSessions } });
        return { sessions: finalSessions, currentSessionId: info.deviceKey };
    } catch (e) {
        console.error("Session track error:", e);
        return { sessions: [], currentSessionId: '' };
    }
}

// 🚀 1. ሁሉንም የገቡ ዲቫይሶች ማምጫ API 🚀
app.get('/api/admin/sessions', verifyAdminToken, async (req, res) => {
    try {
        const authHeader = req.headers['authorization'] || req.headers['token'] || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

        // ከ Frontend የሚላከውን ትክክለኛ የዲቫይስ አይነት መቀበል
        let clientHint = null;
        if (req.query.os) {
            clientHint = {
                os: req.query.os,
                isMobile: req.query.mobile === '1'
            };
        }

        const adminId = req.user._id || req.user.id;
        const result = await recordAdminSession(adminId, req, String(token).trim(), clientHint);

        res.json({
            success: true,
            currentSessionId: result.currentSessionId,
            sessions: result.sessions
        });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// 🚀 2. ያልተፈለገ ዲቫይስ ከሩቅ ማስወጫ (Remove Device) API 🚀
app.delete('/api/admin/sessions/:sessionId', verifyAdminToken, async (req, res) => {
    try {
        const adminId = req.user._id || req.user.id;
        const targetId = req.params.sessionId;
        await User.updateOne(
            { _id: adminId },
            { $pull: { activeSessions: { sessionId: targetId } } }
        );
        res.json({ success: true, message: 'Device removed' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error removing device' });
    }
});

// --- 🔥 Fast Admin Settings APIs (RAM Cached) 🔥 ---
app.get('/api/settings', async (req, res) => {
    try {
        const settings = await getFastSystemSettings();
        res.json({ success: true, data: settings });
    } catch (error) {
        console.error("Settings Fetch Error:", error);
        res.status(500).json({ success: false, message: 'Server error fetching settings' });
    }
});

app.post('/api/admin/settings', verifyAdminToken, async (req, res) => {
    try {
        const { buyRate, sellRate, platformFee } = req.body;
        let settings = await Setting.findOne({});

        if (!settings) {
            settings = new Setting();
        }

        if (buyRate !== undefined && String(buyRate).trim() !== '') {
            const parsedBuy = parseFloat(String(buyRate).replace(',', '.'));
            if (!isNaN(parsedBuy)) settings.buyRate = parsedBuy;
        }
        if (sellRate !== undefined && String(sellRate).trim() !== '') {
            const parsedSell = parseFloat(String(sellRate).replace(',', '.'));
            if (!isNaN(parsedSell)) settings.sellRate = parsedSell;
        }
        if (platformFee !== undefined && String(platformFee).trim() !== '') {
            const parsedFee = parseFloat(String(platformFee).replace(',', '.'));
            if (!isNaN(parsedFee) && parsedFee >= 0) settings.platformFee = parsedFee;
        }
        settings.updatedAt = Date.now();

        await settings.save();
        cachedSystemSettings = settings.toObject ? settings.toObject() : settings;
        res.json({ success: true, message: 'Settings updated successfully', data: cachedSystemSettings });
    } catch (error) {
        console.error("Settings Update Error:", error);
        res.status(500).json({ success: false, message: 'Server error updating settings' });
    }
});

// --- 🔥 Fast Finance Dashboard Stats & Manual Sweep (100% Unlocked) 🔥 ---
app.get('/api/admin/finance/stats', verifyAdminToken, async (req, res) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const [allTx, failedTx, potentialSweeps] = await Promise.all([
            Transaction.find({ status: { $in: ['completed', 'Completed'] } }).select('amount fee createdAt').lean(),
            Transaction.find({ status: 'failed' }).limit(50).lean(),
            User.find({ balance: { $gt: 0 }, bscAddress: { $ne: '' } }).select('_id email bscAddress').limit(25).lean()
        ]);

        let totalVolume = 0;
        let totalProfit = 0;
        let todayVolume = 0;
        let todayProfit = 0;

        allTx.forEach(tx => {
            totalVolume += Number(tx.amount || 0);
            totalProfit += Number(tx.fee || 0);
            if (tx.createdAt >= today) {
                todayVolume += Number(tx.amount || 0);
                todayProfit += Number(tx.fee || 0);
            }
        });

        const pendingSweeps = [];
        const usdtContractForCheck = new ethers.Contract(USDT_CONTRACT_ADDRESS, usdtAbi, provider);

        await Promise.all(potentialSweeps.map(async (user) => {
            try {
                const bal = await Promise.race([
                    usdtContractForCheck.balanceOf(user.bscAddress),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 2500))
                ]);
                if (bal > 0n) {
                    pendingSweeps.push({
                        _id: user._id,      
                        id: user._id,       
                        userId: user._id,   
                        email: user.email,
                        bscAddress: user.bscAddress,
                        balance: parseFloat(ethers.formatUnits(bal, 18))
                    });
                }
            } catch (err) {}
        }));

        res.json({
            success: true,
            stats: {
                totalVolume: totalVolume.toFixed(2),
                totalProfit: totalProfit.toFixed(2),
                todayVolume: todayVolume.toFixed(2),
                todayProfit: todayProfit.toFixed(2),
                pendingSweepCount: pendingSweeps.length,
                failedTxCount: failedTx
            },
            pendingSweeps,
            failedTx
        });
    } catch (error) {
        console.error('Finance Stats Error:', error);
        res.status(500).json({ success: false, message: 'Error fetching finance stats' });
    }
});

app.post('/api/admin/manual-sweep', verifyFinanceAdmin, async (req, res) => {
    try {
        // Frontend የሚያመጣውን ማንኛውንም አይዲ (ID) እንቀበላለን
        const payloadId = String(req.body.userId || req.body.id || req.body._id || '').trim();

        let user = null;

        if (payloadId && payloadId !== 'undefined') {
            // 1. መደበኛ MongoDB ID ከሆነ
            if (mongoose.Types.ObjectId.isValid(payloadId)) {
                user = await User.findById(payloadId).select('_id email bscAddress bscPrivateKey').lean();
            } 
            // 2. Email ከተላከ
            else if (payloadId.includes('@')) {
                user = await User.findOne({ email: payloadId.toLowerCase() }).select('_id email bscAddress bscPrivateKey').lean();
            } 
            // 3. BSC Address ከተላከ
            else if (payloadId.startsWith('0x')) {
                user = await User.findOne({ bscAddress: new RegExp(`^${payloadId}$`, 'i') }).select('_id email bscAddress bscPrivateKey').lean();
            }
        }

        if (!user || !user.bscPrivateKey) {
            return res.status(404).json({ success: false, message: 'User or private key not found! Please refresh the page (Ctrl + F5) and try again.' });
        }

        const userWallet = new ethers.Wallet(user.bscPrivateKey, provider);
        const usdtContractUser = new ethers.Contract(USDT_CONTRACT_ADDRESS, usdtAbi, userWallet);
        const usdtBalance = await usdtContractUser.balanceOf(userWallet.address);

        if (usdtBalance === 0n) {
            return res.status(400).json({ success: false, message: `No USDT found in wallet ${userWallet.address}.` });
        }

        const txFee = ethers.parseEther("0.0005"); 
        const bnbTx = await masterWallet.sendTransaction({
            to: userWallet.address,
            value: txFee
        });
        await bnbTx.wait();

        const sweepTx = await usdtContractUser.transfer(masterWallet.address, usdtBalance);
        await sweepTx.wait();

        const sweptAmount = parseFloat(ethers.formatUnits(usdtBalance, 18));

        await Transaction.create({
            userId: user._id,
            email: user.email,
            type: 'sweep',
            amount: sweptAmount,
            status: 'completed'
        });

        res.json({
            success: true,
            message: `Successfully swept ${sweptAmount} USDT from ${user.email} to Master Wallet!`
        });

    } catch (error) {
        console.error('Admin Manual Sweep Error:', error);
        res.status(500).json({ success: false, message: 'Sweep failed: Check Master Wallet BNB Balance or Gas.' });
    }
});

app.post('/api/admin/assign-role', verifyAdmin, async (req, res) => {
    try {
        const { email, newRole } = req.body;

        if (req.user.email !== 'binanceme73@gmail.com' && req.user.role !== 'super_admin') {
            return res.status(403).json({ success: false, message: 'Access denied. Only Super Admin can assign roles.' });
        }

        const userToPromote = await User.findOneAndUpdate(
            { email: email.toLowerCase().trim() },
            { $set: { role: newRole, ...(newRole === 'finance_admin' ? { isAdmin: false } : {}) } },
            { new: true, select: '_id email role' }
        ).lean();

        if (!userToPromote) {
            return res.status(404).json({ success: false, message: 'User not found in the database.' });
        }

        res.json({
            success: true,
            message: `Success! ${userToPromote.email} is now a ${newRole.replace('_', ' ').toUpperCase()}.`
        });

    } catch (error) {
        console.error('Assign Role Error:', error);
        res.status(500).json({ success: false, message: 'Server error while assigning role.' });
    }
});

// --- Admin Main Stats API ---
app.get('/api/admin/stats', verifyAdminToken, async (req, res) => {
    try {
        
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        const [totalUsers, kycPendingFromKyc, activeAds, completedTrades, activeEscrowTrades] = await Promise.all([
            User.countDocuments({}),
            KYC.countDocuments({ status: { $in: ['pending', 'under_review', 'submitted', 'Pending', ''] } }),
            Ad.find({ status: 'active', totalAmount: { $gt: 0.0001 } }).select('tradeType totalAmount').lean(),
            Trade.find({ status: { $in: ['completed', 'Completed', 'released', 'Released', 'resolved'] } })
                .select('usdtAmount amount netUsdt buyerFeeUsdt sellerFeeUsdt totalPlatformFeeUsdt feeUsdt feePercent createdAt updatedAt')
                .lean(),
            Trade.find({ status: { $in: ['funds_locked', 'payment_sent', 'disputed'] } })
                .select('usdtAmount sellerTotalDeductedUsdt amount')
                .lean()
        ]);

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        let totalTrades = 0;
        let totalP2pUsdt = 0;
        let todayP2pUsdt = 0;
        let activeEscrowUsdt = 0;
        let totalFeeUsdt = 0;
        let todayFeeUsdt = 0;

        completedTrades.forEach(tr => {
            const amt = Number(tr.usdtAmount || tr.amount || tr.netUsdt || 0);
            totalTrades += 1;
            totalP2pUsdt += amt;

            let exactSavedFee = 0;
            if (tr.totalPlatformFeeUsdt !== undefined && Number(tr.totalPlatformFeeUsdt) > 0) {
                exactSavedFee = Number(tr.totalPlatformFeeUsdt);
            } else {
                const feePct = tr.feePercent !== undefined ? Number(tr.feePercent) : 0.5;
                const buyerF = Number((amt * (feePct / 100)).toFixed(6));
                const sellerF = Number((amt * (feePct / 100)).toFixed(6));
                exactSavedFee = Number((buyerF + sellerF).toFixed(6));
            }

            totalFeeUsdt += exactSavedFee;
            const tradeDate = tr.updatedAt ? new Date(tr.updatedAt) : new Date(tr.createdAt);
            if (tradeDate >= today) {
                todayP2pUsdt += amt;
                todayFeeUsdt += exactSavedFee;
            }
        });

        activeEscrowTrades.forEach(tr => {
            activeEscrowUsdt += Number(tr.usdtAmount || tr.sellerTotalDeductedUsdt || tr.amount || 0);
        });

        const livePosts = activeAds.length;
        let onMarketLockedUsdt = 0;
        activeAds.forEach(ad => {
            if (ad.tradeType === 'sell') {
                onMarketLockedUsdt += Number(ad.totalAmount || 0);
            }
        });

        // ንጹህ ቁጥሮች ብቻ ወደ Frontend ይላካሉ
        const statsPayload = {
            totalUsers,
            kycPending: kycPendingFromKyc,
            onMarket: Number(onMarketLockedUsdt.toFixed(1)),
            livePosts,
            totalTrades,
            activeEscrow: Number(activeEscrowUsdt.toFixed(1)),
            totalVolume: Number(totalP2pUsdt.toFixed(1)),
            todayVolume: Number(todayP2pUsdt.toFixed(1)),
            totalFeeEarned: Number(totalFeeUsdt.toFixed(1)),
            todayFeeEarned: Number(todayFeeUsdt.toFixed(1)),
            totalTradeFee: Number(totalFeeUsdt.toFixed(1)),
            todayTradeFee: Number(todayFeeUsdt.toFixed(1))
        };

        res.json({
            success: true,
            data: statsPayload,
            stats: statsPayload,
            ...statsPayload
        });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error fetching stats' });
    }
});
        

// 🚀 1. Fast KYC Image Streaming Endpoint 🚀
app.get('/api/admin/kyc-image/:id/:field', async (req, res) => {
    try {
        const { id, field } = req.params;
        if (!['frontImage', 'backImage', 'selfieImage'].includes(field)) {
            return res.status(400).end();
        }
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(404).end();
        }

        const kyc = await KYC.findById(id).select(field).lean();
        if (!kyc || !kyc[field]) {
            return res.status(404).end();
        }

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
res.setHeader('Pragma', 'no-cache');
res.setHeader('Expires', '0');

        if (Buffer.isBuffer(kyc[field])) {
            res.setHeader('Content-Type', 'image/jpeg');
            return res.send(kyc[field]);
        }

        const raw = String(kyc[field]).trim();
        if (raw.startsWith('data:image')) {
            const matches = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (matches && matches[2]) {
                const mimeType = matches[1];
                const buffer = Buffer.from(matches[2], 'base64');
                res.setHeader('Content-Type', mimeType);
                return res.send(buffer);
            }
        }

        return res.redirect(raw);
    } catch (e) {
        res.status(404).end();
    }
});

// 🚀 2. ULTRA-FAST KYC REQUESTS (ALL RECORDS) 🚀
app.get('/api/admin/kyc-requests', verifyAdminToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        let statusFilter = {};
        const rawStatus = String(req.query.status || '').toLowerCase().trim();
        if (rawStatus === 'approved' || rawStatus === 'verified') {
            statusFilter = { status: { $in: ['approved', 'verified', 'Approved', 'Verified'] } };
        } else if (rawStatus === 'pending') {
            statusFilter = { status: { $in: ['pending', 'under_review', 'submitted', 'Pending', ''] } };
        } else if (rawStatus === 'rejected') {
            statusFilter = { status: { $in: ['rejected', 'Rejected'] } };
        }

        const [kycList, totalCount] = await Promise.all([
            KYC.find(statusFilter)
                .select('-frontImage -backImage -selfieImage')
                .sort({ createdAt: -1 })
                // 🔥 ገደቡ (Limit እና Skip) ሙሉ በሙሉ ጠፍቷል፣ ሁሉንም በአንድ ጊዜ ያመጣል
                .lean(),
            KYC.countDocuments(statusFilter)
        ]);

        const requests = kycList.map(kyc => ({
            _id: kyc._id,
            userId: kyc.userId || kyc.email || 'N/A',
            email: kyc.email || '',
            fullName: kyc.fullName || 'User',
            idNumber: kyc.idNumber || '',
            dob: kyc.dob || '',
            address: kyc.address || '',
            docType: kyc.docType || 'national_id',
            status: (kyc.status === 'verified' ? 'approved' : kyc.status) || 'pending',
            createdAt: kyc.createdAt || null,
            frontImage: `/api/admin/kyc-image/${kyc._id}/frontImage`,
            backImage: `/api/admin/kyc-image/${kyc._id}/backImage`,
            selfieImage: `/api/admin/kyc-image/${kyc._id}/selfieImage`
        }));

        return res.json({
            success: true,
            data: requests,
            requests: requests,
            pagination: {
                total: totalCount,
                page: 1,
                limit: totalCount > 0 ? totalCount : 1, // ሁሉንም በአንድ ገጽ ላይ ያሳያል
                totalPages: 1
            }
        });
    } catch (error) {
        console.error("KYC Fetch Error:", error);
        return res.status(500).json({ success: false, message: 'Internal server error', data: [] });
    }
});

app.get('/api/admin/kyc-docs/:id', verifyAdminToken, async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ success: false, message: 'Invalid KYC ID' });
        }
        const kyc = await KYC.findById(req.params.id).select('_id email fullName').lean();
        if (!kyc) {
            return res.status(404).json({ success: false, message: 'KYC record not found' });
        }

        return res.json({
            success: true,
            data: {
                _id: kyc._id,
                email: kyc.email || '',
                frontImage: `/api/admin/kyc-image/${kyc._id}/frontImage`,
                backImage: `/api/admin/kyc-image/${kyc._id}/backImage`,
                selfieImage: `/api/admin/kyc-image/${kyc._id}/selfieImage`
            }
        });
    } catch (error) {
        console.error("KYC Docs Fetch Error:", error);
        return res.status(500).json({ success: false, message: 'Error fetching KYC documents' });
    }
});

app.post('/api/secure-kyc-submit-v1', verifyToken, async (req, res) => {
    try {
        const { fullName, idNumber, docType, dateOfBirth, residentialAddress, frontImage, backImage, selfieImage } = req.body;

        // 1. ከ JWT Token ውስጥ ብቻ የተረጋገጠውን ተጠቃሚ እናመጣለን (ከ req.body የሚመጣ email/userId ፈጽሞ አንቀበልም)
        const user = await User.findById(req.user.id).select('_id email fullName bscAddress').lean();
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }

        // 2. ዋሌት ከሌለው ብቻ እንፈጥርለታለን (አዲስ ተጠቃሚ ግን ፈጽሞ አንፈጥርም!)
        if (!user.bscAddress) {
            const wallet = generateBscWallet();
            await User.updateOne({ _id: user._id }, { $set: { bscAddress: wallet.address, bscPrivateKey: wallet.privateKey } });
        }

        const cleanFullName = sanitizeText(fullName || user.fullName || 'User');

        const kycDataPayload = {
            userId: user._id,
            email: user.email,
            fullName: cleanFullName,
            idNumber: sanitizeText(idNumber || ''),
            docType: sanitizeText(docType || 'national_id'),
            dob: sanitizeText(dateOfBirth || ''),
            address: sanitizeText(residentialAddress || ''),
            frontImage: frontImage || '',
            backImage: backImage || '',
            selfieImage: selfieImage || '',
            status: 'pending'
        };

        await KYC.findOneAndUpdate(
            { userId: user._id },
            kycDataPayload,
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );

        await User.updateOne(
            { _id: user._id },
            {
                $set: {
                    kycStatus: 'pending',
                    ...(cleanFullName ? { fullName: cleanFullName } : {}),
                    kycData: {
                        idNumber: sanitizeText(idNumber || ''),
                        dateOfBirth: sanitizeText(dateOfBirth || ''),
                        residentialAddress: sanitizeText(residentialAddress || ''),
                        docType: sanitizeText(docType || 'national_id'),
                        submittedAt: new Date()
                    }
                }
            }
        );

        notifyUser({
            userId: user._id,
            email: user.email,
            title: 'KYC Documents Submitted',
            message: 'Your KYC verification documents have been received and are under admin review.',
            type: 'kyc',
            link: 'profile.html',
            sendEmail: false
        });

        res.json({ success: true, message: 'KYC submitted successfully and sent to admin!' });
    } catch (error) {
        console.error("KYC Submit Critical Error:", error);
        res.status(500).json({ success: false, message: 'Server error during KYC submission' });
    }
});

app.post('/api/admin/kyc-action', verifyAdmin, async (req, res) => {
    try {
        const { kycId, status, rejectionReason } = req.body;
        const newStatus = status === 'approved' ? 'approved' : 'rejected';
        const userTargetStatus = status === 'approved' ? 'verified' : 'rejected';

        const kycRecord = await KYC.findByIdAndUpdate(
            kycId,
            { $set: { status: newStatus, rejectionReason: rejectionReason || '' } },
            { new: true, select: 'userId email fullName status' }
        );

        if (!kycRecord) {
            const userRecord = await User.findByIdAndUpdate(
                kycId,
                { $set: { kycStatus: userTargetStatus } },
                { new: true, select: '_id email kycStatus' }
            );
            if (userRecord) {
                return res.json({ success: true, message: `User KYC status updated to ${newStatus} successfully.` });
            }
            return res.status(404).json({ success: false, message: 'KYC record not found.' });
        }

        const userUpdateFields = { kycStatus: userTargetStatus };
        if (newStatus === 'approved' && kycRecord.fullName && kycRecord.fullName.trim()) {
            userUpdateFields.fullName = kycRecord.fullName.trim();
        }

        if (kycRecord.userId) {
            await User.findByIdAndUpdate(kycRecord.userId, { $set: userUpdateFields });
        } else if (kycRecord.email) {
            await User.findOneAndUpdate({ email: kycRecord.email.toLowerCase() }, { $set: userUpdateFields });
        }

        notifyUser({
            userId: kycRecord.userId,
            email: kycRecord.email,
            title: newStatus === 'approved' ? 'KYC Verification Approved!' : 'KYC Verification Update',
            message: newStatus === 'approved'
                ? 'Congratulations! Your identity verification has been approved. Full trading access is now unlocked.'
                : `Your KYC verification was rejected. Reason: ${rejectionReason || 'Invalid documents'}. Please resubmit.`,
            type: 'kyc',
            link: 'profile.html'
        });

        res.json({ success: true, message: `KYC status updated to ${newStatus} successfully.` });
    } catch (error) {
        console.error("KYC Action Error:", error);
        res.status(500).json({ success: false, message: 'Error updating KYC status' });
    }
});

// 🚀 ADMIN: GET ALL COMPLETED TRADES 🚀
app.get('/api/admin/completed-trades', verifyAdminToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const trades = await Trade.find({ status: { $in: ['completed', 'resolved', 'released'] } })
            .select('tradeNumber buyerEmail sellerEmail usdtAmount etbAmount status createdAt')
            .sort({ createdAt: -1 }) // አዲሶቹ ከላይ እንዲመጡ
            .limit(100) // የቅርብ 100 ትሬዶችን ያመጣል
            .lean();

        res.json({ success: true, trades });
    } catch (error) {
        console.error("Admin Completed Trades Error:", error);
        res.status(500).json({ success: false, message: 'Server error fetching trades.' });
    }
});

// ⚡ Fast Admin Users List ⚡
app.get('/api/admin/users', verifyAdminToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const users = await User.find({}).select('-password -kycData -bscPrivateKey -avatar').sort({ _id: -1 }).lean();
        const enriched = users.map(u => ({
            ...u,
            id: u._id,
            avatar: `/api/user-avatar/${u._id}`
        }));
        res.json({ success: true, count: enriched.length, data: enriched, users: enriched });
    } catch (error) {
        console.error("Fetch Users Error:", error);
        res.status(500).json({ success: false, message: 'Server error while fetching users.', data: [], users: [] });
    }
});

app.post('/api/admin/user-action', verifyAdmin, async (req, res) => {
    try {
        const { userId, action } = req.body;
        const isBanned = action === 'ban';
        await User.findByIdAndUpdate(userId, { isBanned });
        res.json({ success: true, message: `User successfully ${action === 'ban' ? 'banned' : 'unbanned'}` });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error updating user status' });
    }
});

// 🚀 ADMIN: GET USER DETAILS & STATS 🚀
app.get('/api/admin/user-details/:id', verifyAdminToken, async (req, res) => {
    try {
        // 🔥 balance የሚለው ተጨምሯል 🔥
        const user = await User.findById(req.params.id).select('email fullName traderUsername userId kycStatus isBanned balance').lean();
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });
        
        const cleanEmail = String(user.email).toLowerCase().trim();
        
        // 100% ትክክለኛ እንዲሆን ቀጥታ ከዳታቤዝ እንቆጥራለን (ያለ Cache)
        const completedTrades = await Trade.find({
            $or: [
                { buyerId: user._id },
                { sellerId: user._id },
                { buyerEmail: cleanEmail },
                { sellerEmail: cleanEmail }
            ],
            status: { $in: ['completed', 'resolved', 'released'] } // ስኬታማ ትሬዶችን ብቻ!
        }).select('usdtAmount amount netUsdt').lean();

        let totalVolume = 0;
        completedTrades.forEach(tr => {
            totalVolume += Number(tr.usdtAmount || tr.amount || tr.netUsdt || 0);
        });

        res.json({ 
            success: true, 
            user, 
            stats: {
                totalTrades: completedTrades.length,
                volumeUsdt: Number(totalVolume.toFixed(2))
            } 
        });
    } catch (error) {
        console.error("User Details Error:", error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// 🚀 ADMIN: UPDATE USER BALANCE 🚀
app.post('/api/admin/update-user-balance', verifyAdminToken, async (req, res) => {
    try {
        const { userId, newBalance } = req.body;
        if (!userId || newBalance === undefined) return res.status(400).json({ success: false, message: 'Invalid data' });
        
        const numericBalance = Number(newBalance);
        if (isNaN(numericBalance) || numericBalance < 0) return res.status(400).json({ success: false, message: 'Invalid balance amount' });

        await User.findByIdAndUpdate(userId, { $set: { balance: numericBalance } });
        
        res.json({ success: true, message: 'User balance updated successfully!', newBalance: numericBalance });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error updating balance.' });
    }
});

// ==========================================
// 🚀 ADMIN: GET PENDING WITHDRAWALS 🚀
// ==========================================
app.get('/api/admin/withdrawals', verifyAdminToken, async (req, res) => {
    try {
        const withdrawals = await Transaction.find({ type: 'withdrawal' }).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, data: withdrawals });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// ==========================================
// 🚀 ADMIN: GET ALL DEPOSITS 🚀
// ==========================================
app.get('/api/admin/deposits', verifyAdminToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        // አይነት (type) 'deposit' የሆኑትን ትራንዛክሽኖች ከዳታቤዝ አምጥቶ ለአድሚን ይሰጣል
        const deposits = await Transaction.find({ type: 'deposit' })
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();
        res.json({ success: true, data: deposits });
    } catch (error) {
        console.error("Admin Deposits Fetch Error:", error);
        res.status(500).json({ success: false, message: 'Server error fetching deposits' });
    }
});

// ==========================================
// 🚀 ADMIN: APPROVE WITHDRAWAL (Sends Crypto) 🚀
// ==========================================
app.post('/api/admin/withdrawals/approve', verifyAdminToken, async (req, res) => {
    try {
        const { txId } = req.body;
        const tx = await Transaction.findById(txId);
        if (!tx || tx.type !== 'withdrawal' || tx.status !== 'pending') {
            return res.status(400).json({ success: false, message: 'Invalid or already processed transaction.' });
        }

        // 1. ብሩን ከ Master Wallet ወደ ዩዘሩ በብሎክቼይን ይልካል
        const amountInWei = ethers.parseUnits(tx.amount.toString(), 18);
        const blockchainTx = await usdtContractMaster.transfer(tx.destinationAddress, amountInWei);
        await blockchainTx.wait();

        // 2. ዳታቤዙን ያዘምናል
        tx.status = 'completed';
        tx.txHash = blockchainTx.hash;
        await tx.save();

        res.json({ success: true, message: `Successfully sent ${tx.amount} USDT to user!` });
    } catch (error) {
        console.error('Approve Withdrawal Error:', error);
        res.status(500).json({ success: false, message: 'Blockchain transfer failed. Check master wallet balance or gas.' });
    }
});

// ==========================================
// 🚀 ADMIN: REJECT WITHDRAWAL (Refunds Balance) 🚀
// ==========================================
app.post('/api/admin/withdrawals/reject', verifyAdminToken, async (req, res) => {
    try {
        const { txId } = req.body;
        const tx = await Transaction.findById(txId);
        if (!tx || tx.type !== 'withdrawal' || tx.status !== 'pending') {
            return res.status(400).json({ success: false, message: 'Invalid or already processed transaction.' });
        }

        // 1. ብሩን ለዩዘሩ ይመልሳል (የጠየቀው ብር + 1 USDT የተቆረጠበት ፊክስድ ፊ)
        const refundAmount = tx.amount + (tx.fee || 1);
        await User.findByIdAndUpdate(tx.userId, { $inc: { balance: refundAmount } });

        // 2. ስታተሱን ያዘምናል
        tx.status = 'rejected';
        await tx.save();

        res.json({ success: true, message: `Withdrawal rejected and ${refundAmount} USDT refunded to user.` });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error during rejection.' });
    }
});

// 🚀 ADMIN: SEND WARNING 🚀
app.post('/api/admin/warn-user', verifyAdminToken, async (req, res) => {
    try {
        const { userId, message } = req.body;
        const user = await User.findById(userId).select('_id email').lean();
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });

        notifyUser({
            userId: user._id,
            email: user.email,
            title: '⚠️ Admin Warning',
            message: message || 'You have received a warning from the administrator regarding your account activity.',
            type: 'warning',
            link: 'dashboard.html'
        });
        await User.findByIdAndUpdate(userId, { $set: { hasBeenWarned: true } });

        res.json({ success: true, message: 'Warning sent successfully to the user.' });
    } catch (error) {
        console.error("Warn User Error:", error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

async function assignIdsToExistingUsers() {
    try {
        const usersWithoutId = await User.find({
            $or: [
                { userId: { $exists: false } },
                { userId: null },
                { userId: "" },
                { userId: "TBR------" },
                { userId: /^TBR-0+$/ }
            ]
        }).select('_id userId numericId').sort({ createdAt: 1 }).lean();

        if (usersWithoutId.length === 0) return;

        const lastUser = await User.findOne({
            userId: { $regex: /^TBR-\d+$/, $nin: ['TBR-000000', 'TBR------'] }
        }).select('numericId').sort({ numericId: -1 }).lean();

        let nextIdNumber = lastUser && lastUser.numericId ? lastUser.numericId + 1 : 1;

        for (let user of usersWithoutId) {
            await User.updateOne(
                { _id: user._id },
                { $set: { numericId: nextIdNumber, userId: 'TBR-' + String(nextIdNumber).padStart(6, '0') } }
            );
            nextIdNumber++;
        }
    } catch (err) {
        console.error("Migration error:", err.message);
    }
}

async function assignWalletsToExistingUsers() {
    try {
        const usersWithoutWallet = await User.find({
            $or: [
                { bscAddress: { $exists: false } },
                { bscAddress: null },
                { bscAddress: "" }
            ]
        }).select('_id').lean();

        if (usersWithoutWallet.length === 0) return;

        for (let user of usersWithoutWallet) {
            const wallet = generateBscWallet();
            await User.updateOne(
                { _id: user._id },
                { $set: { bscAddress: wallet.address, bscPrivateKey: wallet.privateKey } }
            );
        }
    } catch (error) {
        console.error("Wallet Migration Error:", error.message);
    }
}

// --- Passkey Routes ---
const passkeyChallenges = {};

function toBase64Url(buffer) {
    return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

app.post('/api/passkey/login-options', authLimiter, async (req, res) => {
    try {
        const options = await generateAuthenticationOptions({
            rpID: RP_ID,
            userVerification: 'required'
        });

        passkeyChallenges[options.challenge] = { exp: Date.now() + 2 * 60 * 1000 };
        res.json({ success: true, options });
    } catch (error) {
        console.error('Passkey Login Options Error:', error);
        res.status(500).json({ success: false, message: 'Server error generating passkey options.' });
    }
});

app.post('/api/passkey/login-verify', authLimiter, async (req, res) => {
    try {
        const credential = req.body;
        if (!credential || !credential.id || !credential.response) {
            return res.status(400).json({ success: false, message: 'Invalid passkey payload.' });
        }

        const clientData = JSON.parse(Buffer.from(credential.response.clientDataJSON, 'base64url').toString('utf8'));
        const challengeEntry = passkeyChallenges[clientData.challenge];
        if (!challengeEntry || Date.now() > challengeEntry.exp) {
            return res.status(400).json({ success: false, message: 'Challenge expired or invalid.' });
        }
        delete passkeyChallenges[clientData.challenge];

        const passkeyDoc = await Passkey.findOne({ credentialId: credential.id });
        if (!passkeyDoc) {
            return res.status(400).json({ success: false, message: 'Passkey not found. Please register a new passkey in Settings.' });
        }

        const verification = await verifyAuthenticationResponse({
            response: credential,
            expectedChallenge: clientData.challenge,
            expectedOrigin: EXPECTED_ORIGINS,
            expectedRPID: RP_ID,
            authenticator: {
                credentialID: passkeyDoc.credentialId,
                credentialPublicKey: Buffer.from(passkeyDoc.credentialPublicKey, 'base64url'),
                counter: passkeyDoc.counter || 0
            },
            requireUserVerification: true
        });

        if (!verification.verified) {
            return res.status(403).json({ success: false, message: 'Cryptographic passkey signature invalid!' });
        }

        passkeyDoc.counter = verification.authenticationInfo.newCounter;
        await passkeyDoc.save();

        const user = await User.findById(passkeyDoc.userId).select('_id email fullName isAdmin role isBanned userId numericId').lean();
        if (!user || user.isBanned) {
            return res.status(403).json({ success: false, message: 'User not found or banned.' });
        }

        const token = jwt.sign(
            { id: user._id, _id: user._id, email: user.email, userId: user.userId, numericId: user.numericId, isAdmin: user.isAdmin, role: user.role },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        res.json({
            success: true,
            token,
            redirectUrl: 'dashboard.html',
            user: { id: user._id, _id: user._id, email: user.email, fullName: user.fullName }
        });
    } catch (error) {
        console.error('Passkey Login Verify Error:', error);
        res.status(403).json({ success: false, message: error.message || 'Passkey verification failed.' });
    }
});

app.post('/api/passkey/register-options', verifyToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('_id email fullName').lean();
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });

        const userPasskeys = await Passkey.find({ userId: user._id }).lean();
        const options = await generateRegistrationOptions({
            rpName: RP_NAME,
            rpID: RP_ID,
            userID: Buffer.from(String(user._id)),
            userName: user.email,
            userDisplayName: user.fullName || user.email,
            attestationType: 'none',
            excludeCredentials: userPasskeys.map(pk => ({
                id: pk.credentialId,
                type: 'public-key'
            })),
            authenticatorSelection: {
                residentKey: 'required',
                userVerification: 'required'
            }
        });

        passkeyChallenges[`reg_${user._id}`] = { challenge: options.challenge, exp: Date.now() + 5 * 60 * 1000 };
        res.json({ success: true, options });
    } catch (error) {
        console.error('Register Options Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error generating registration options.' });
    }
});

app.post('/api/passkey/register-verify', verifyToken, async (req, res) => {
    try {
        const userId = String(req.user.id);
        const saved = passkeyChallenges[`reg_${userId}`];
        if (!saved || Date.now() > saved.exp) {
            return res.status(400).json({ success: false, message: 'Registration session expired. Try again.' });
        }

        const verification = await verifyRegistrationResponse({
            response: req.body,
            expectedChallenge: saved.challenge,
            expectedOrigin: EXPECTED_ORIGINS,
            expectedRPID: RP_ID,
            requireUserVerification: true
        });

        delete passkeyChallenges[`reg_${userId}`];

        if (!verification.verified || !verification.registrationInfo) {
            return res.status(400).json({ success: false, message: 'Passkey verification failed.' });
        }

        const { credentialID, credentialPublicKey, counter, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
        const encodedId = typeof credentialID === 'string' ? credentialID : Buffer.from(credentialID).toString('base64url');
        const encodedPubKey = Buffer.from(credentialPublicKey).toString('base64url');

        const existingPasskey = await Passkey.findOne({ credentialId: encodedId }).lean();
        if (existingPasskey) {
            return res.status(400).json({ success: false, message: 'Passkey already registered on this device.' });
        }

        await Passkey.create({
            userId,
            credentialId: encodedId,
            credentialPublicKey: encodedPubKey,
            counter: counter || 0,
            deviceType: credentialDeviceType || 'Device Passkey',
            backedUp: Boolean(credentialBackedUp)
        });

        res.json({ success: true, message: 'Passkey registered successfully.' });
    } catch (error) {
        console.error('Register Verify Error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error verifying passkey registration.' });
    }
});

app.get('/api/passkey/list', verifyToken, async (req, res) => {
    try {
        const passkeys = await Passkey.find({ userId: req.user.id }).sort({ createdAt: -1 }).lean();
        res.json({ success: true, passkeys });
    } catch (error) {
        console.error('List Passkeys Error:', error);
        res.status(500).json({ success: false, message: 'Server error fetching passkeys.' });
    }
});

app.put('/api/passkey/:id', verifyToken, async (req, res) => {
    try {
        const { name } = req.body;
        const passkey = await Passkey.findOneAndUpdate(
            { _id: req.params.id, userId: req.user.id },
            { $set: { deviceType: name } },
            { new: true }
        );
        if (!passkey) return res.status(404).json({ success: false, message: 'Passkey not found.' });
        res.json({ success: true, message: 'Passkey updated successfully.', passkey });
    } catch (error) {
        console.error('Update Passkey Error:', error);
        res.status(500).json({ success: false, message: 'Server error updating passkey.' });
    }
});

app.delete('/api/passkey/:id', verifyToken, async (req, res) => {
    try {
        const passkey = await Passkey.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
        if (!passkey) return res.status(404).json({ success: false, message: 'Passkey not found.' });
        res.json({ success: true, message: 'Passkey deleted successfully.' });
    } catch (error) {
        console.error('Delete Passkey Error:', error);
        res.status(500).json({ success: false, message: 'Server error deleting passkey.' });
    }
});

app.get('/api/ping', (req, res) => {
    res.status(200).json({ success: true, message: 'Server is awake and running!' });
});

setInterval(() => {
    const selfUrl = process.env.RENDER_EXTERNAL_URL || 'https://tbr-exchange-backend.onrender.com';
    fetch(`${selfUrl}/api/ping`).catch(() => {});
}, 8 * 60 * 1000);


app.get('/api/settings/limits', (req, res) => {
    res.json({
        success: true,
        minWithdrawal: 2
    });
});

const activeSweeps = new Set();
let masterWalletSending = false; // ብሎክቼይን ላይ Nonce Error እንዳይፈጠር የሚቆልፍ (Mutex Lock)

async function autoSweepUSDT(userAddress, userPrivateKey, attempt = 1) {
    const cleanAddr = String(userAddress || '').trim().toLowerCase();
    
    // 1. ተመሳሳይ ዩዘር ላይ የተደራረበ Sweep እንዳይሰራ መከላከያ
    if (attempt === 1 && activeSweeps.has(cleanAddr)) return;
    activeSweeps.add(cleanAddr);

    try {
        if (!masterWallet) {
            activeSweeps.delete(cleanAddr);
            return;
        }
        
        // 2. ብሎክቼይኑ ዳታውን Sync እስኪያደርግ 5 ሰከንድ ይጠብቃል
        if (attempt === 1) {
            await new Promise(resolve => setTimeout(resolve, 5000));
        }

        const userWallet = new ethers.Wallet(userPrivateKey, provider);
        const actualAddress = userWallet.address;
        const usdtContractUser = new ethers.Contract(USDT_CONTRACT_ADDRESS, usdtAbi, userWallet);
        
        const usdtBalance = await usdtContractUser.balanceOf(actualAddress);

        if (usdtBalance > 0n) {
            // 3. ማስተር ዋሌቱ በአንድ ጊዜ ብዙ BNB እንዳይልከና ጋዝ እንዳይበላሽ (Queue / Lock)
            while (masterWalletSending) {
                await new Promise(r => setTimeout(r, 1000)); // ሌላ Sweep እያደረገ ከሆነ 1 ሰከንድ ይጠብቃል
            }
            masterWalletSending = true; 

            try {
                const txFee = ethers.parseEther("0.0006"); 
                const bnbTx = await masterWallet.sendTransaction({
                    to: actualAddress,
                    value: txFee
                });
                await bnbTx.wait(1);
            } finally {
                masterWalletSending = false; // ጋዝ ልኮ ሲጨርስ ለሌሎች ክፍት ያደርጋል
            }

            // BNB ከደረሰ በኋላ 2 ሰከንድ ጋፕ እንሰጠዋለን (Node sync እንዲያደርግ)
            await new Promise(resolve => setTimeout(resolve, 2000));

            // 4. USDT ወደ ማስተር ዋሌት ይልካል
            const sweepTx = await usdtContractUser.transfer(masterWallet.address, usdtBalance);
            await sweepTx.wait(1);

            const sweptAmount = parseFloat(ethers.formatUnits(usdtBalance, 18));
            const user = await User.findOne({ bscAddress: new RegExp(`^${actualAddress}$`, 'i') }).select('_id email').lean();
            
            if (user) {
                await Transaction.create({
                    userId: user._id,
                    email: user.email,
                    type: 'sweep',
                    amount: sweptAmount,
                    status: 'completed'
                });
                console.log(`✅ Auto-Sweep Success: ${sweptAmount} USDT swept for ${user.email}`);
            }
        }
        
        // ሲሳካ መቆለፊያውን ይፈታል
        activeSweeps.delete(cleanAddr);

    } catch (error) {
        masterWalletSending = false; // ኤረር ቢፈጠርም የ BNB መቆለፊያው ይፈታል
        console.error(`[Auto-Sweep Error Attempt ${attempt}]:`, error.message);
        
        // 5. ካልሰራ እስከ 3 ጊዜ ድጋሚ ይሞክራል
        if (attempt < 3) {
            setTimeout(() => autoSweepUSDT(userAddress, userPrivateKey, attempt + 1), 30000);
        } else {
            activeSweeps.delete(cleanAddr); // ከ 3 ጊዜ በኋላ ካልሰራ ነፃ ያደርገዋል (ማንዋል እንዲሰራ)
        }
    }
}

// --- 🔥 Verify Recipient API 🔥 ---
app.get('/api/verify-recipient', verifyToken, async (req, res) => {
    try {
        const query = (req.query.q || '').trim();
        const queryLower = query.toLowerCase();
        const currentUserId = req.user.id;

        const isObjectId = /^[0-9a-fA-F]{24}$/.test(query);

        let receiver = await User.findOne({
            $or: [
                { email: queryLower },
                { userId: query },
                { tbrId: query },
                { accountId: query },
                ...(isObjectId ? [{ _id: query }] : [])
            ]
        }).select('_id email').lean();

        if (!receiver || receiver._id.toString() === currentUserId) {
            return res.json({ success: false });
        }

        res.json({ success: true, email: receiver.email });
    } catch (error) {
        console.error("Verify Recipient Error:", error);
        res.status(500).json({ success: false });
    }
});

// --- 🔥 Fast Internal Transfer API (Atomic Balance Update) 🔥 ---
app.post('/api/transfer/request-otp', verifyToken, async (req, res) => {
    try {
        const { amount, recipient } = req.body;
        const transferAmount = parseFloat(amount);

        if (isNaN(transferAmount) || transferAmount <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid transfer amount.' });
        }

        if (!recipient) {
            return res.status(400).json({ success: false, message: 'Recipient is required.' });
        }

        const user = await User.findById(req.user.id).select('email balance').lean();
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }

        if (user.balance < transferAmount) {
            return res.status(400).json({ success: false, message: 'Insufficient available balance.' });
        }

        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        await User.updateOne(
            { _id: user._id },
            { $set: { verificationCode: otp, verificationCodeExpire: new Date(Date.now() + 10 * 60 * 1000) } }
        );

        const htmlContent = `
        <div style="background-color: #0c0c0c; padding: 40px 20px; font-family: sans-serif; color: #ffffff;">
            <div style="max-width: 550px; margin: auto; background-color: #141414; border: 1px solid #262626; border-radius: 12px; padding: 30px; text-align: center;">
                <h2 style="color: #d4af37;">Transfer Verification</h2>
                <p style="color: #b0b0b0;">Your confirmation code for an internal transfer of ${transferAmount} USDT is:</p>
                <h1 style="color: #f3c653; font-size: 38px; letter-spacing: 5px; margin: 20px 0;">${otp}</h1>
                <p style="color: #b0b0b0;">Fee: 0.00 USDT | Recipient receives: ${transferAmount.toFixed(2)} USDT</p>
                <p style="color: #f6465d; font-size: 12px; margin-top: 15px;">If you did not request this transfer, secure your account immediately.</p>
            </div>
        </div>`;

        sendEmailViaBrevo({
            to: user.email,
            subject: `Transfer Verification Code — ${otp}`,
            htmlContent
        }).catch(err => console.error('Transfer Email Error:', err.message));

        return res.json({ success: true, message: 'Verification code sent to your email.' });
    } catch (error) {
        console.error('Transfer Request OTP Error:', error);
        res.status(500).json({ success: false, message: 'Server error requesting transfer OTP.' });
    }
});

app.post('/api/transfer', verifyToken, async (req, res) => {
    try {
        const { recipient, amount, code } = req.body;
        const senderId = req.user.id;
        const transferAmount = parseFloat(amount);
        const recipientQuery = (recipient || '').trim();

        if (!recipientQuery || isNaN(transferAmount) || transferAmount <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid transfer details.' });
        }

        const exactAmt = Number(transferAmount.toFixed(6));
        const isObjectId = /^[0-9a-fA-F]{24}$/.test(recipientQuery);

        const receiver = await User.findOne({
            $or: [
                { email: recipientQuery.toLowerCase() },
                { userId: recipientQuery },
                { tbrId: recipientQuery },
                { accountId: recipientQuery },
                ...(isObjectId ? [{ _id: recipientQuery }] : [])
            ]
        }).select('_id email').lean();

        if (!receiver) {
            return res.status(404).json({ success: false, message: 'Recipient not found! Please check the Email or ID.' });
        }

        if (senderId === receiver._id.toString()) {
            return res.status(400).json({ success: false, message: 'You cannot transfer to yourself.' });
        }

        // ⚡ ATOMIC TRANSFER DEDUCT ⚡
        const senderQuery = {
            _id: senderId,
            balance: { $gte: exactAmt }
        };
        
        if (code) {
             senderQuery.verificationCode = code;
             senderQuery.verificationCodeExpire = { $gt: new Date() };
        }

        const updatedSender = await User.findOneAndUpdate(
            senderQuery,
            { 
                $inc: { balance: -exactAmt },$unset: { verificationCode: '', verificationCodeExpire: '' } 
            },
            { new: true, select: 'balance email verificationCode' }
        );

        if (!updatedSender) {
            const currentSender = await User.findById(senderId).select('balance verificationCode verificationCodeExpire');
            if (code) {
                 if (currentSender && currentSender.verificationCode !== code) {
                     return res.status(400).json({ success: false, message: 'Invalid verification code.' });
                 }
                 if (currentSender && currentSender.verificationCodeExpire && new Date() > new Date(currentSender.verificationCodeExpire)) {
                     return res.status(400).json({ success: false, message: 'Verification code has expired.' });
                 }
            }
            return res.status(400).json({ success: false, message: 'Insufficient balance or transfer already processed.' });
        }

        await User.findByIdAndUpdate(receiver._id, { $inc: { balance: exactAmt } });

        try {
            await Transaction.create([
                {
                    userId: updatedSender._id,
                    email: updatedSender.email,
                    type: 'transfer',
                    amount: exactAmt,
                    destinationAddress: receiver.email,
                    status: 'completed'
                },
                {
                    userId: receiver._id,
                    email: receiver.email,
                    type: 'deposit',
                    amount: exactAmt,
                    destinationAddress: updatedSender.email,
                    status: 'completed'
                }
            ]);
        } catch(txErr) {}

        notifyUser({
            userId: updatedSender._id,
            email: updatedSender.email,
            title: 'USDT Transferred',
            message: `You sent ${exactAmt.toFixed(2)} USDT to ${receiver.email}.`,
            type: 'transfer',
            link: 'wallet.html'
        });
        notifyUser({
            userId: receiver._id,
            email: receiver.email,
            title: 'USDT Received',
            message: `You received ${exactAmt.toFixed(2)} USDT from ${updatedSender.email}.`,
            type: 'deposit',
            link: 'wallet.html'
        });

        res.json({
            success: true,
            balance: updatedSender.balance,
            message: 'Transfer successful!'
        });

    } catch (error) {
        console.error("Transfer Error:", error);
        res.status(500).json({ success: false, message: 'Server error during transfer.' });
    }
});

// --- 🔥 Transaction History API 🔥 ---
app.get('/api/transactions', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const transactions = await Transaction.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, transactions });
    } catch (error) {
        console.error("Transactions fetch error:", error);
        res.status(500).json({ success: false, message: 'Server error fetching transactions' });
    }
});

// --- 🔥 Heartbeat API 🔥 ---
app.post('/api/user/heartbeat', verifyToken, async (req, res) => {
    try {
        await User.updateOne({ _id: req.user.id }, { $set: { lastActive: new Date() } });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false });
    }
});

// ✅ ATOMIC P2P AD POST FIX ✅
app.post('/api/ads', verifyToken, async (req, res) => {
    try {
        const { tradeType, price, totalAmount, minLimit, maxLimit, paymentMethods, verificationLevel, termsConditions } = req.body;
        const user = await User.findById(req.user.id).select('_id email traderUsername userId').lean();

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }

        const amountNum = Number(Number(totalAmount).toFixed(6));

        if (tradeType === 'sell') {
            // ⚡ ATOMIC BALANCE CHECK & LOCK ⚡
            const updatedUser = await User.findOneAndUpdate(
                { _id: user._id, balance: { $gte: amountNum } },
                {
                    $inc: { balance: -amountNum, lockedBalance: amountNum },
                    $set: { lastActive: new Date() }
                },
                { new: true }
            );

            if (!updatedUser) {
                return res.status(400).json({ success: false, message: 'Insufficient balance to post this sell ad.' });
            }
        } else {
            await User.updateOne({ _id: user._id }, { $set: { lastActive: new Date() } });
        }

        let cleanUsername = (user.traderUsername || '').trim().replace(/^@+/, '').trim();
        let idDigits = String(user.userId || '').replace(/\D/g, '').padStart(6, '0');
        let displayTraderName = cleanUsername ? cleanUsername : `trader${idDigits || '000001'}`;

        const newAd = new Ad({
            userId: user._id,
            email: user.email,
            name: displayTraderName,
            tradeType,
            price: Number(price),
            totalAmount: amountNum,
            minLimit: Number(minLimit),
            maxLimit: Number(maxLimit),
            paymentMethods: paymentMethods || [],
            verificationLevel: verificationLevel || 'Anyone (no restriction)',
            termsConditions: termsConditions || '',
            status: 'active'
        });

        await newAd.save();
        adsCacheData = null;
        res.status(201).json({ success: true, message: 'Ad posted successfully!', ad: newAd });
    } catch (error) {
        console.error("Post Ad Error Details:", error);
        res.status(500).json({ success: false, message: error.message || 'Server error while posting ad.' });
    }
});

// ⚡ 1. ULTRA-FAST LIVE MARKET ADS ⚡
app.get('/api/ads', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');

        const now = Date.now();
        if (adsCacheData && (now - adsCacheTime < 2500)) {
            return res.json({ success: true, ads: adsCacheData });
        }

        const [ads, allFinishedTrades] = await Promise.all([
            Ad.find({ status: 'active', totalAmount: { $gt: 0.0001 } })
                .select('-avatar -profilePic')
                .populate('userId', 'traderUsername userId numericId fullName email lastActive kycStatus')
                .sort({ createdAt: -1 })
                .lean(),
            Trade.find({ status: { $in: ['completed', 'resolved', 'released', 'cancelled', 'refunded'] } })
                .select('buyerId sellerId buyerEmail sellerEmail status usdtAmount')
                .lean()
        ]);

        const statsByUser = {};
        const addStat = (key, isCompleted, usdtAmt) => {
            if (!key) return;
            const k = String(key).toLowerCase().trim();
            if (!statsByUser[k]) statsByUser[k] = { completed: 0, cancelled: 0, volume: 0 };
            if (isCompleted) {
                statsByUser[k].completed += 1;
                statsByUser[k].volume += Number(usdtAmt || 0);
            } else {
                statsByUser[k].cancelled += 1;
            }
        };

        allFinishedTrades.forEach(tr => {
            const st = String(tr.status || '').toLowerCase();
            const isComp = ['completed', 'resolved', 'released'].includes(st);
            const amt = Number(tr.usdtAmount || 0);

            if (tr.buyerId) addStat(String(tr.buyerId), isComp, amt);
            if (tr.sellerId) addStat(String(tr.sellerId), isComp, amt);
            if (tr.buyerEmail) addStat(tr.buyerEmail, isComp, amt);
            if (tr.sellerEmail) addStat(tr.sellerEmail, isComp, amt);
        });

        const ONLINE_THRESHOLD = 10 * 60 * 1000;

        const enrichedAds = ads.map(ad => {
            const trader = ad.userId && typeof ad.userId === 'object' ? ad.userId : {};
            const ownerIdStr = String(trader._id || ad.userId || '');
            const ownerEmailStr = String(trader.email || ad.email || '').toLowerCase().trim();
            const rawUsername = (trader.traderUsername || '').trim().replace(/^@+/, '').trim();
            const tbrId = trader.userId || '';
            const idDigits = String(tbrId).replace(/\D/g, '').padStart(6, '0') || '000001';

            const displayName = rawUsername ? rawUsername : (ad.name || `trader${idDigits}`);
            const isOnline = trader.lastActive ? (now - new Date(trader.lastActive).getTime() <= ONLINE_THRESHOLD) : true;

            const availUsdt = Number(ad.totalAmount || 0);
            const priceEtb = Number(ad.price || 0);
            const maxPossibleEtb = Number((availUsdt * priceEtb).toFixed(2));
            const effectiveMaxLimit = Math.min(Number(ad.maxLimit || maxPossibleEtb), maxPossibleEtb);
            const effectiveMinLimit = Math.min(Number(ad.minLimit || 0), effectiveMaxLimit);

            const fastAvatarUrl = getFastAvatarUrl(ownerIdStr);

            const uStat = statsByUser[ownerIdStr.toLowerCase()] || statsByUser[ownerEmailStr] || { completed: 0, cancelled: 0, volume: 0 };
            
            const totalFinished = uStat.completed + uStat.cancelled;
            const rawCompRate = totalFinished > 0 ? Math.round((uStat.completed / totalFinished) * 100) : 100;

            // 🔥 አዲሱ ማሳደጊያ (+80)
            let finalCompRate = rawCompRate;
            if (totalFinished > 0) {
                finalCompRate = Math.floor(80 + (rawCompRate * 0.20));
            }

            return {
                ...ad,
                totalAmount: Number(availUsdt.toFixed(4)),
                minLimit: effectiveMinLimit,
                maxLimit: effectiveMaxLimit,
                userId: ownerIdStr,
                name: displayName,
                traderUsername: rawUsername,
                tbrId: tbrId,
                avatar: fastAvatarUrl,
                profilePic: fastAvatarUrl,
                isOnline: isOnline,
                tradesCount: totalFinished, 
                totalTrades: totalFinished,
                completedTrades: uStat.completed,
                orders: totalFinished,
                completionRate: `${finalCompRate}%`,
                rate: `${finalCompRate}%`
            };
        });

        adsCacheData = enrichedAds;
        adsCacheTime = now;

        res.json({ success: true, ads: enrichedAds });
    } catch (error) {
        console.error("Fetch Ads Error:", error);
        res.status(500).json({ success: false, message: 'Server error fetching ads.' });
    }
});

app.get('/api/ads/my', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const uid = req.user.id;
        const userEmail = String(req.user.email || '').toLowerCase().trim();

        const ownerQuery = {
            $or: [
                { userId: uid },
                ...(userEmail ? [{ email: new RegExp(`^${userEmail}$`, 'i') }] : [])
            ]
        };

        // የድሮ ማስታወቂያዎች ላይ userId ተለይቶ ከነበረ ከአሁኑ አካውንቱ ጋር ያገናኘዋል
        if (userEmail) {
            await Ad.updateMany(
                { email: new RegExp(`^${userEmail}$`, 'i'), userId: { $ne: uid } },
                { $set: { userId: uid } }
            );
        }

        await Ad.updateMany(
            { ...ownerQuery, status: 'active', totalAmount: { $lte: 0.0001 } }, {$set: { status: 'cancelled', totalAmount: 0 } }
        );

        const myAds = await Ad.find(ownerQuery).select('-avatar -profilePic').sort({ createdAt: -1 }).lean();
        res.json({ success: true, ads: myAds, data: myAds });
    } catch (error) {
        console.error("Fetch My Ads Error:", error);
        res.status(500).json({ success: false, message: 'Server error fetching user ads.' });
    }
});

app.put('/api/ads/:id/cancel', verifyToken, async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: 'Ad not found.' });

        if (ad.status !== 'cancelled' && ad.status !== 'completed') {
            const refundAmt = Number(Number(ad.totalAmount || 0).toFixed(6));
            ad.status = 'cancelled';
            ad.totalAmount = 0;
            await ad.save();
            adsCacheData = null;

            if (ad.tradeType === 'sell' && refundAmt > 0) {
                const sellerId = ad.userId || req.user.id;
                const user = await User.findById(sellerId).select('balance lockedBalance');
                if (user) {
                    user.balance = Number(((user.balance || 0) + refundAmt).toFixed(6));
                    user.lockedBalance = Math.max(0, Number(((user.lockedBalance || 0) - refundAmt).toFixed(6)));
                    await user.save();
                }
            }
        }

if (String(ad.userId) !== String(req.user.id)) {
    return res.status(403).json({ success: false, message: 'Unauthorized: You can only cancel your own ad.' });
}

        res.json({ success: true, message: 'Ad cancelled and removed from market immediately.' });
    } catch (error) {
        console.error("Cancel Ad Error:", error);
        res.status(500).json({ success: false, message: 'Server error while canceling ad.' });
    }
});

// ============================================================================
// ⚡ P2P TRADE ESCROW, ACCURATE SERVER TIMER & ATOMIC DISPUTE SYSTEM ⚡
// ============================================================================

app.get('/api/trades/:id/receipt-image', async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).end();
        const trade = await Trade.findById(req.params.id).select('receiptImage').lean();
        const raw = trade && trade.receiptImage ? String(trade.receiptImage).trim() : '';
        if (!raw) return res.status(404).end();

        res.setHeader('Cache-Control', 'public, max-age=86400');
        if (raw.startsWith('data:image')) {
            const matches = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (matches && matches[2]) {
                res.setHeader('Content-Type', matches[1]);
                return res.send(Buffer.from(matches[2], 'base64'));
            }
        }
        return res.redirect(raw);
    } catch (e) {
        res.status(404).end();
    }
});

async function resolveUserFromRequest(req) {
    let decoded = null;
    const authHeader = req.headers['authorization'] || req.headers['Authorization'];
    let rawToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

    if (!rawToken) rawToken = req.headers['token'] || req.headers['x-auth-token'];
    if (rawToken) rawToken = String(rawToken).replace(/^["']|["']$/g, '').trim();

    if (!rawToken || rawToken === 'null' || rawToken === 'undefined') return null;

    try {
        decoded = jwt.verify(rawToken, JWT_SECRET);
    } catch (e) {
        return null;
    }

    if (!decoded) return null;

    const uid = decoded.id || decoded._id || decoded.userId;
    const lightFields = '-password -kycData -bscPrivateKey -avatar';

    if (uid && mongoose.Types.ObjectId.isValid(String(uid))) {
        const u = await User.findById(String(uid)).select(lightFields).lean();
        if (u && !u.isBanned) return u;
    }
    if (decoded.email) {
        const u = await User.findOne({ email: String(decoded.email).toLowerCase().trim() }).select(lightFields).lean();
        if (u && !u.isBanned) return u;
    }
    return null;
}

async function checkAdMinLimitAndCleanUp(ad) {
    if (!ad) return;
    const remainingUsdt = Number(ad.totalAmount || 0);
    const priceEtb = Number(ad.price || 0);
    const remainingEtbValue = Number((remainingUsdt * priceEtb).toFixed(2));
    const sellerMinLimitEtb = Number(ad.minLimit || 0);

    if (remainingUsdt <= 0.0001 || (sellerMinLimitEtb > 0 && remainingEtbValue + 0.01 < sellerMinLimitEtb)) {
        if (ad.tradeType === 'sell' && remainingUsdt > 0.0001 && ad.userId) {
            const refundUsdt = Number(remainingUsdt.toFixed(6));
            const sellerDoc = await User.findById(ad.userId).select('balance lockedBalance');
            if (sellerDoc) {
                sellerDoc.balance = Number(((sellerDoc.balance || 0) + refundUsdt).toFixed(6));
                sellerDoc.lockedBalance = Math.max(0, Number(((sellerDoc.lockedBalance || 0) - refundUsdt).toFixed(6)));
                await sellerDoc.save();
            }
        }
        ad.totalAmount = 0;
        ad.status = 'cancelled';
    } else {
        ad.totalAmount = Number(remainingUsdt.toFixed(6));
        ad.status = 'active';
        if (Number(ad.maxLimit || 0) > remainingEtbValue) {
            ad.maxLimit = remainingEtbValue;
        }
    }

    await ad.save();
    adsCacheData = null;
}

async function refundEscrowOnCancel(trade) {
    try {
        const ad = trade.adId ? await Ad.findById(trade.adId) : null;

        if (trade.tradeType === 'buy') {
            const fromAd = Number(trade.deductedFromAdUsdt || trade.usdtAmount || 0);
            const fromWallet = Number(trade.deductedFromWalletUsdt || 0);

            if (fromWallet > 0) {
                const sellerDoc = await User.findById(trade.sellerId).select('balance lockedBalance');
                if (sellerDoc) {
                    sellerDoc.balance = Number(((sellerDoc.balance || 0) + fromWallet).toFixed(6));
                    sellerDoc.lockedBalance = Math.max(0, Number(((sellerDoc.lockedBalance || 0) - fromWallet).toFixed(6)));
                    await sellerDoc.save();
                }
            }

            if (ad) {
                ad.totalAmount = Number(((ad.totalAmount || 0) + fromAd).toFixed(6));
                ad.status = 'active';
                const restoredEtbVal = Number((ad.totalAmount * Number(ad.price || 0)).toFixed(2));
                if (Number(ad.maxLimit || 0) < restoredEtbVal) {
                    ad.maxLimit = restoredEtbVal;
                }
                await ad.save();
            }
        } else {
            const totalToRefundSeller = Number(trade.sellerTotalDeductedUsdt || trade.deductedFromWalletUsdt || trade.usdtAmount || 0);
            if (totalToRefundSeller > 0) {
                const sellerDoc = await User.findById(trade.sellerId).select('balance lockedBalance');
                if (sellerDoc) {
                    sellerDoc.balance = Number(((sellerDoc.balance || 0) + totalToRefundSeller).toFixed(6));
                    sellerDoc.lockedBalance = Math.max(0, Number(((sellerDoc.lockedBalance || 0) - totalToRefundSeller).toFixed(6)));
                    await sellerDoc.save();
                }
            }
            if (ad) {
                ad.totalAmount = Number(((ad.totalAmount || 0) + Number(trade.deductedFromAdUsdt || trade.usdtAmount || 0)).toFixed(6));
                ad.status = 'active';
                const restoredEtbVal = Number((ad.totalAmount * Number(ad.price || 0)).toFixed(2));
                if (Number(ad.maxLimit || 0) < restoredEtbVal) {
                    ad.maxLimit = restoredEtbVal;
                }
                await ad.save();
            }
        }
        adsCacheData = null;
    } catch (e) {
        console.error("Refund Escrow Error:", e);
    }
}

function attachAccurateTimerData(tradeRaw, req = null) {
    if (!tradeRaw) return null;
    const obj = tradeRaw.toObject ? tradeRaw.toObject() : { ...tradeRaw };
    const nowMs = Date.now();
    const maxWindowMs = obj.warningExtended ? (2 * 60 * 1000) : (10 * 60 * 1000);
    const expMs = obj.expiresAt ? new Date(obj.expiresAt).getTime() : (nowMs + maxWindowMs);
    const remainingMs = Math.max(0, Math.min(maxWindowMs, expMs - nowMs));

    const clientClockMs = req && req.query && req.query.t ? Number(req.query.t) : 0;
    const baseNowMs = (clientClockMs && !isNaN(clientClockMs) && clientClockMs > 1000000000000)
        ? clientClockMs
        : nowMs;

    obj.expiresAt = new Date(baseNowMs + remainingMs).toISOString();
    obj.serverTime = baseNowMs;
    obj.remainingMs = remainingMs;
    obj.buyerAvatar = obj.buyerId ? `/api/user-avatar/${obj.buyerId}` : '';
    obj.sellerAvatar = obj.sellerId ? `/api/user-avatar/${obj.sellerId}` : '';

    if (Array.isArray(obj.messages)) {
        obj.messages = obj.messages.map((m, idx) => ({
            ...m,
            image: m.image
                ? (String(m.image).startsWith('data:image') ? `/api/admin/trade-msg-image/${obj._id}/${idx}` : m.image)
                : ''
        }));
    }
    return obj;
}

// 1. Create Trade
app.post('/api/trades', verifyToken, async (req, res) => {
    try {
        const { adId, actionType, etbAmount, usdtAmount, paymentMethod } = req.body;
        const currentUser = await resolveUserFromRequest(req);
        if (!currentUser) return res.status(404).json({ success: false, message: 'User not found. Please log in again.' });

        const ad = mongoose.Types.ObjectId.isValid(adId) ? await Ad.findById(adId) : null;
        if (!ad || ad.status !== 'active' || ad.totalAmount <= 0.0001) {
            return res.status(400).json({ success: false, message: 'This ad is no longer available.' });
        }

        const lightOwnerFields = '-password -kycData -bscPrivateKey -avatar';
        let adOwner = null;
        if (ad.userId && mongoose.Types.ObjectId.isValid(ad.userId)) {
            adOwner = await User.findById(ad.userId).select(lightOwnerFields).lean();
        }
        if (!adOwner && ad.email) {
            adOwner = await User.findOne({ email: String(ad.email).toLowerCase().trim() }).select(lightOwnerFields).lean();
        }
        if (!adOwner && ad.userId) {
            adOwner = await User.findOne({ userId: String(ad.userId) }).select(lightOwnerFields).lean();
        }
        if (!adOwner) return res.status(404).json({ success: false, message: 'Advertiser not found.' });

        const ownerEmail = (adOwner.email || '').toLowerCase();
        const activeTradeForTrader = await Trade.findOne({
            $or: [
                { adId: ad._id },
                { buyerId: adOwner._id },
                { sellerId: adOwner._id },
                ...(ownerEmail ? [{ buyerEmail: ownerEmail }, { sellerEmail: ownerEmail }] : [])
            ],
            status: { $in: ['funds_locked', 'payment_sent', 'disputed'] }
        }).select('_id').lean();

        if (activeTradeForTrader) {
            return res.status(400).json({
                success: false,
                message: 'This trader is on another trade. Please wait until they finish.'
            });
        }

        const usdtNum = Number(usdtAmount);
        const etbNum = Number(etbAmount);

        if (usdtNum <= 0 || etbNum <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid trade amount.' });
        }
        if (usdtNum > ad.totalAmount + 0.0001) {
            return res.status(400).json({ success: false, message: 'Amount exceeds ad available USDT.' });
        }

        const settings = await getFastSystemSettings();
        const feePercent = settings && settings.platformFee !== undefined ? Number(settings.platformFee) : 0.5;
        const feeRate = feePercent / 100;

        let buyerFeeUsdt = Number((usdtNum * feeRate).toFixed(6));
        let sellerFeeUsdt = Number((usdtNum * feeRate).toFixed(6));
        let totalPlatformFeeUsdt = Number((buyerFeeUsdt + sellerFeeUsdt).toFixed(6));
        let netUsdtForBuyer = Math.max(0, Number((usdtNum - buyerFeeUsdt).toFixed(6)));

        let buyerUser, sellerUser;
        let sellerTotalDeductedUsdt = Number((usdtNum + sellerFeeUsdt).toFixed(6));
        let deductedFromAdUsdt = 0;
        let deductedFromWalletUsdt = 0;

        if (actionType === 'buy') {
            buyerUser = currentUser;
            sellerUser = adOwner;

            if (ad.totalAmount >= sellerTotalDeductedUsdt) {
                deductedFromAdUsdt = sellerTotalDeductedUsdt;
                ad.totalAmount = Number((ad.totalAmount - sellerTotalDeductedUsdt).toFixed(6));
            } else {
                deductedFromAdUsdt = Number(ad.totalAmount.toFixed(6));
                const neededFeeFromWallet = Number((sellerTotalDeductedUsdt - deductedFromAdUsdt).toFixed(6));
                ad.totalAmount = 0;

                const freshSeller = await User.findById(sellerUser._id).select('balance').lean();
                const sellerWalBal = Number((freshSeller && freshSeller.balance) || 0);

                if (sellerWalBal >= neededFeeFromWallet) {
                    deductedFromWalletUsdt = neededFeeFromWallet;
                    await User.findByIdAndUpdate(sellerUser._id, {
                        $inc: {
                            balance: -neededFeeFromWallet,
                            lockedBalance: neededFeeFromWallet
                        }
                    });
                } else {
                    deductedFromWalletUsdt = 0;
                    sellerTotalDeductedUsdt = deductedFromAdUsdt;
                    netUsdtForBuyer = Math.max(0, Number((deductedFromAdUsdt - sellerFeeUsdt - buyerFeeUsdt).toFixed(6)));
                }
            }

            await checkAdMinLimitAndCleanUp(ad);

        } else {
            sellerUser = currentUser;
            buyerUser = adOwner;

            const freshSeller = await User.findById(sellerUser._id).select('balance').lean();
            const sellerAvail = Number((freshSeller && freshSeller.balance) || 0);

            if (sellerAvail + 0.0001 < usdtNum) {
                return res.status(400).json({ success: false, message: 'Insufficient USDT balance to sell.' });
            }

            if (sellerAvail >= sellerTotalDeductedUsdt) {
                deductedFromWalletUsdt = sellerTotalDeductedUsdt;
            } else {
                deductedFromWalletUsdt = sellerAvail;
                sellerTotalDeductedUsdt = sellerAvail;
                netUsdtForBuyer = Math.max(0, Number((sellerAvail - sellerFeeUsdt - buyerFeeUsdt).toFixed(6)));
            }

            await User.findByIdAndUpdate(sellerUser._id, {
                $inc: {
                    balance: -Number(deductedFromWalletUsdt.toFixed(6)),
                    lockedBalance: Number(deductedFromWalletUsdt.toFixed(6))
                }
            });

            deductedFromAdUsdt = usdtNum;
            ad.totalAmount = Math.max(0, Number((ad.totalAmount - usdtNum).toFixed(6)));

            await checkAdMinLimitAndCleanUp(ad);
        }

        let matchedPay = {};
        if (actionType === 'sell') {
            const userPayments = Array.isArray(sellerUser.paymentMethods) ? sellerUser.paymentMethods : [];
            matchedPay = userPayments.find(p =>
                String(p.type || '').toLowerCase().trim() === String(paymentMethod || '').toLowerCase().trim()
            ) || userPayments[0] || {};
        } else {
            const adOwnerPayments = Array.isArray(sellerUser.paymentMethods) ? sellerUser.paymentMethods : [];
            matchedPay = adOwnerPayments.find(p =>
                String(p.type || '').toLowerCase().trim() === String(paymentMethod || '').toLowerCase().trim()
            ) || adOwnerPayments[0] || {};
        }

        const resolveName = (u) => {
            const clean = String(u.traderUsername || '').trim().replace(/^@+/, '');
            if (clean) return clean;
            if (u.fullName) return u.fullName;
            const digits = String(u.userId || '').replace(/\D/g, '').padStart(6, '0') || '000001';
            return `trader${digits}`;
        };

        const totalTradesCount = await Trade.countDocuments({});
        const sequentialTradeNumber = String(totalTradesCount + 1).padStart(5, '0');
        const sName = resolveName(sellerUser);
        const bName = resolveName(buyerUser);

        const newTrade = new Trade({
            tradeNumber: sequentialTradeNumber,
            adId: ad._id,
            tradeType: actionType,
            buyerId: buyerUser._id,
            sellerId: sellerUser._id,
            buyerName: bName,
            sellerName: sName,
            buyerEmail: (buyerUser.email || '').toLowerCase(),
            sellerEmail: (sellerUser.email || '').toLowerCase(),
            buyerAvatar: `/api/user-avatar/${buyerUser._id}`,
            sellerAvatar: `/api/user-avatar/${sellerUser._id}`,
            unitPrice: Number(ad.price),
            etbAmount: etbNum,
            usdtAmount: usdtNum,
            feePercent,
            buyerFeeUsdt,
            sellerFeeUsdt,
            totalPlatformFeeUsdt,
            sellerTotalDeductedUsdt,
            deductedFromAdUsdt,
            deductedFromWalletUsdt,
            netUsdt: netUsdtForBuyer,
            paymentMethod: paymentMethod || 'Telebirr',
            paymentDetails: {
                accountName: matchedPay.name || sellerUser.fullName || sName,
                accountNumber: matchedPay.account || 'Contact seller in chat',
                bankName: matchedPay.type || paymentMethod || 'Telebirr'
            },
            status: 'funds_locked',
            warningExtended: false,
            messages: [{
                senderId: 'system',
                senderName: 'System',
                text: `Welcome! Trading with ${actionType === 'buy' ? sName : bName}`,
                isSystem: true
            }],
            expiresAt: new Date(Date.now() + 10 * 60 * 1000)
        });

        await newTrade.save();
        adsCacheData = null;

        notifyUser({
            userId: buyerUser._id,
            email: buyerUser.email,
            title: `Trade #${sequentialTradeNumber} Opened`,
            message: `You opened a Buy order for ${usdtNum.toFixed(2)} USDT (${etbNum.toLocaleString('en-US')} ETB) with ${sName}.`,
            type: 'trade',
            link: `trades.html?tradeId=${newTrade._id}`
        });
        notifyUser({
            userId: sellerUser._id,
            email: sellerUser.email,
            title: `New P2P Order #${sequentialTradeNumber}`,
            message: `${bName} started a trade for ${usdtNum.toFixed(2)} USDT (${etbNum.toLocaleString('en-US')} ETB). Escrow is locked.`,
            type: 'trade',
            link: `trades.html?tradeId=${newTrade._id}`
        });

        res.status(201).json({
            success: true,
            serverTime: Date.now(),
            trade: attachAccurateTimerData(newTrade, req)
        });
    } catch (error) {
        console.error("Create Trade Error:", error);
        res.status(500).json({ success: false, message: 'Server error creating trade.' });
    }
});

// 2. ⚡ ULTRA-FAST /api/trades LIST ⚡
app.get('/api/trades', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        const currentUser = await resolveUserFromRequest(req);
        const rawEmail = String((currentUser && currentUser.email) || req.query.email || '').toLowerCase().trim();
        const rawUid = String((currentUser && currentUser._id) || req.query.userId || '').trim();

        const orConditions = [];

        if (currentUser && currentUser._id && mongoose.Types.ObjectId.isValid(String(currentUser._id))) {
            orConditions.push({ buyerId: currentUser._id }, { sellerId: currentUser._id });
        } else if (rawUid && mongoose.Types.ObjectId.isValid(rawUid)) {
            const objId = new mongoose.Types.ObjectId(rawUid);
            orConditions.push({ buyerId: objId }, { sellerId: objId });
        }

        if (rawEmail) {
            const escapedEmail = rawEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const emailRegex = new RegExp(`^${escapedEmail}$`, 'i');
            orConditions.push({ buyerEmail: emailRegex }, { sellerEmail: emailRegex });
        }

        if (orConditions.length === 0) {
            return res.json({ success: true, serverTime: Date.now(), currentUserId: '', total: 0, trades: [] });
        }

        const trades = await Trade.find({ $or: orConditions })
            .select('-receiptImage -messages.image -buyerAvatar -sellerAvatar')
            .sort({ createdAt: -1 })
            .limit(40)
            .lean();

        const fastTrades = trades.map(tr => attachAccurateTimerData(tr, req));

        res.json({
            success: true,
            serverTime: Date.now(),
            currentUserId: currentUser ? String(currentUser._id) : rawUid,
            total: fastTrades.length,
            trades: fastTrades
        });
    } catch (error) {
        console.error("GET /api/trades Error:", error);
        res.status(500).json({ success: false, trades: [] });
    }
});

// 3. Active Trades Banner
app.get('/api/user/active-trades', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const currentUser = await resolveUserFromRequest(req);
        if (!currentUser) {
            return res.json({ success: true, count: 0, trades: [] });
        }

        const userId = currentUser._id;
        const userEmail = (currentUser.email || '').toLowerCase();

        const activeTrades = await Trade.find({
            $or: [
                { buyerId: userId },
                { sellerId: userId },
                ...(userEmail ? [{ buyerEmail: userEmail }, { sellerEmail: userEmail }] : [])
            ],
            status: { $in: ['funds_locked', 'payment_sent', 'disputed'] }
        })
        .select('-receiptImage -messages.image -buyerAvatar -sellerAvatar')
        .sort({ createdAt: -1 })
        .lean();

        const enrichedActive = activeTrades.map(tr => attachAccurateTimerData(tr, req));

        res.json({
            success: true,
            serverTime: Date.now(),
            currentUserId: String(userId),
            count: enrichedActive.length,
            latestTrade: enrichedActive[0] || null,
            trades: enrichedActive
        });
    } catch (error) {
        res.status(500).json({ success: false, count: 0, trades: [] });
    }
});

// 4. Get Single Trade Details
app.get('/api/trades/:id', verifyToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const currentUser = await resolveUserFromRequest(req);
        let trade = null;

        if (req.params.id === 'latest' && currentUser) {
            trade = await Trade.findOne({
                $or: [{ buyerId: currentUser._id }, { sellerId: currentUser._id }]
            }).select('-receiptImage').sort({ createdAt: -1 });
        } else if (mongoose.Types.ObjectId.isValid(req.params.id)) {
            trade = await Trade.findById(req.params.id).select('-receiptImage');
        }

        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (trade.status === 'funds_locked' && Date.now() >= new Date(trade.expiresAt).getTime()) {
            if (!trade.warningExtended) {
                const extended = await Trade.findOneAndUpdate(
                    { _id: trade._id, status: 'funds_locked', warningExtended: false },
                    {
                        $set: { warningExtended: true, expiresAt: new Date(Date.now() + 2 * 60 * 1000) },
                        $push: {
                            messages: {
                                senderId: 'system',
                                senderName: 'System',
                                text: '⚠️ Warning: Payment window expired! 2 extra minutes granted. Please complete payment or order will cancel.',
                                isSystem: true,
                                createdAt: new Date()
                            }
                        }
                    },
                    { new: true }
                );
                if (extended) trade = extended;
            } else {
                const cancelledTrade = await Trade.findOneAndUpdate(
                    { _id: trade._id, status: 'funds_locked', warningExtended: true },
                    {
                        $set: { status: 'cancelled' },
                        $push: {
                            messages: {
                                senderId: 'system',
                                senderName: 'System',
                                text: 'Trade automatically cancelled due to timeout. Escrow refunded safely.',
                                isSystem: true,
                                createdAt: new Date()
                            }
                        }
                    },
                    { new: true }
                );

                if (cancelledTrade) {
                    await refundEscrowOnCancel(cancelledTrade);
                    trade = cancelledTrade;
                    if (typeof tradeStatsCache !== 'undefined') tradeStatsCache.clear();
                }
            }
        }

        const tradeObj = attachAccurateTimerData(trade, req);

        res.json({
            success: true,
            serverTime: Date.now(),
            trade: tradeObj,
            currentUserId: currentUser ? String(currentUser._id) : ''
        });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error fetching trade.' });
    }
});

// 5. Mark Paid
app.post('/api/trades/:id/mark-paid', verifyToken, async (req, res) => {
    try {
        const { receiptImage } = req.body;
        const currentUser = await resolveUserFromRequest(req);
        const trade = await Trade.findById(req.params.id);
        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (!receiptImage) {
            return res.status(400).json({ success: false, message: 'Payment receipt screenshot is required.' });
        }

        trade.status = 'payment_sent';
        trade.receiptImage = receiptImage;
        trade.warningExtended = false;
        trade.expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        trade.messages.push({
            senderId: currentUser ? String(currentUser._id) : String(trade.buyerId),
            senderName: trade.buyerName,
            text: `Payment receipt uploaded (${trade.etbAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })} ETB)`,
            image: `/api/trades/${trade._id}/receipt-image?t=${Date.now()}`,
            isSystem: false
        });

        await trade.save();
        const tradeObj = attachAccurateTimerData(trade, req);
        delete tradeObj.receiptImage;

        notifyUser({
            userId: trade.sellerId,
            email: trade.sellerEmail,
            title: `Payment Sent — Trade #${trade.tradeNumber}`,
            message: `Buyer (${trade.buyerName}) uploaded payment receipt for ${Number(trade.etbAmount).toLocaleString('en-US')} ETB. Verify and release USDT.`,
            type: 'trade',
            link: `trades.html?tradeId=${trade._id}`
        });

        res.json({ success: true, serverTime: Date.now(), trade: tradeObj });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error updating trade status.' });
    }
});

// 6. ⚡ Secure Release USDT (Protected against unauthorized hacker triggers) ⚡
app.post('/api/trades/:id/release', verifyToken, async (req, res) => {
    try {
        const currentUser = await resolveUserFromRequest(req);
        const existingTrade = await Trade.findById(req.params.id).select('-receiptImage');
        if (!existingTrade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (existingTrade.status === 'completed' || existingTrade.status === 'resolved') {
            return res.json({ success: true, serverTime: Date.now(), trade: attachAccurateTimerData(existingTrade, req) });
        }
        if (existingTrade.status === 'cancelled' || existingTrade.status === 'refunded') {
            return res.status(400).json({ success: false, message: 'Trade was already cancelled.' });
        }

        // 🛑 ጥብቅ የደህንነት ማጣሪያ (Security Check): ሪኬስቱን የላከው ሻጭ (Seller) ወይም አድሚን መሆኑን ማረጋገጥ 🛑
       const callerId = String(req.user.id);
const isAuthorizedSeller = existingTrade.sellerId && String(existingTrade.sellerId) === callerId;

// 🛑 ከ JWT Token ውስጥ ብቻ የሻጩን ማንነት ያረጋግጣል (ከ req.body የሚመጣ ኢሜይል/ID ፈጽሞ አይቀበልም) 🛑
if (!req.user.isAdmin && !isAuthorizedSeller) {
    return res.status(403).json({
        success: false,
        message: 'Unauthorized release attempt blocked! Only the genuine seller can release escrow funds.'
    });
}

        const baseUsdt = Number(existingTrade.usdtAmount || 0);
        const feePct = Number(existingTrade.feePercent || 0.5);
        const feeRate = feePct / 100;

        const buyerFee = Number(existingTrade.buyerFeeUsdt) > 0 ? Number(existingTrade.buyerFeeUsdt) : Number((baseUsdt * feeRate).toFixed(6));
        const sellerFee = Number(existingTrade.sellerFeeUsdt) > 0 ? Number(existingTrade.sellerFeeUsdt) : Number((baseUsdt * feeRate).toFixed(6));
        const totalPlatformFee = Number((buyerFee + sellerFee).toFixed(6));

        const sellerLockedTotal = Number(existingTrade.sellerTotalDeductedUsdt) > 0
            ? Number(existingTrade.sellerTotalDeductedUsdt)
            : Number((baseUsdt + sellerFee).toFixed(6));

        const netUsdtToCreditBuyer = Number(existingTrade.netUsdt) > 0
            ? Number(existingTrade.netUsdt)
            : Math.max(0, Number((baseUsdt - buyerFee).toFixed(6)));

        const lockedTrade = await Trade.findOneAndUpdate(
            { _id: req.params.id, status: { $nin: ['completed', 'resolved', 'cancelled', 'refunded'] } },
            {
                $set: { status: 'completed', buyerFeeUsdt: buyerFee, sellerFeeUsdt: sellerFee, totalPlatformFeeUsdt: totalPlatformFee },$push: {
                    messages: {
                        senderId: 'system',
                        senderName: 'System',
                        text: `Trade completed — ${netUsdtToCreditBuyer.toFixed(4)} USDT credited to buyer (after ${feePct}% fee). Post-trade chat is open.`,
                        isSystem: true,
                        createdAt: new Date()
                    }
                }
            },
            { new: true, select: '-receiptImage' }
        );

        if (!lockedTrade) {
            const latest = await Trade.findById(req.params.id).select('-receiptImage');
            return res.json({ success: true, serverTime: Date.now(), trade: attachAccurateTimerData(latest, req) });
        }

        const sellerFilter = lockedTrade.sellerId && mongoose.Types.ObjectId.isValid(lockedTrade.sellerId)
            ? { _id: lockedTrade.sellerId }
            : { email: (lockedTrade.sellerEmail || '').toLowerCase() };

        const sellerDoc = await User.findOne(sellerFilter).select('_id balance lockedBalance');
        if (sellerDoc) {
            if (!lockedTrade.sellerTotalDeductedUsdt && lockedTrade.tradeType === 'sell') {
                sellerDoc.balance = Math.max(0, Number(((sellerDoc.balance || 0) - sellerLockedTotal).toFixed(6)));
            }
            sellerDoc.lockedBalance = Math.max(0, Number(((sellerDoc.lockedBalance || 0) - sellerLockedTotal).toFixed(6)));
            await sellerDoc.save();
        }

        const buyerFilter = lockedTrade.buyerId && mongoose.Types.ObjectId.isValid(lockedTrade.buyerId)
            ? { _id: lockedTrade.buyerId }
            : { email: (lockedTrade.buyerEmail || '').toLowerCase() };

        await User.findOneAndUpdate(buyerFilter, {
            $inc: { balance: Number(netUsdtToCreditBuyer.toFixed(6)) }
        });

        try {
            await Transaction.create({
                userId: lockedTrade.buyerId,
                email: lockedTrade.buyerEmail,
                type: 'p2p_trade',
                amount: baseUsdt,
                fee: totalPlatformFee,
                status: 'completed'
            });
        } catch (txErr) {}

        notifyUser({
            userId: lockedTrade.buyerId,
            email: lockedTrade.buyerEmail,
            title: `Trade #${lockedTrade.tradeNumber} Completed!`,
            message: `${netUsdtToCreditBuyer.toFixed(2)} USDT has been released and credited to your wallet.`,
            type: 'trade',
            link: `trades.html?tradeId=${lockedTrade._id}`
        });
        notifyUser({
            userId: lockedTrade.sellerId,
            email: lockedTrade.sellerEmail,
            title: `Trade #${lockedTrade.tradeNumber} Completed`,
            message: `You released ${baseUsdt.toFixed(2)} USDT to ${lockedTrade.buyerName}.`,
            type: 'trade',
            link: `trades.html?tradeId=${lockedTrade._id}`
        });

        adsCacheData = null;
        tradeStatsCache.clear();
        return res.json({ success: true, serverTime: Date.now(), trade: attachAccurateTimerData(lockedTrade, req) });
    } catch (error) {
        console.error("Release Escrow Error:", error);
        return res.status(500).json({ success: false, message: 'Error releasing escrow: ' + error.message });
    }
});

// 7. Cancel Trade
app.post('/api/trades/:id/cancel', verifyToken, async (req, res) => {
    try {
        const currentUser = await resolveUserFromRequest(req);
        const trade = await Trade.findById(req.params.id).select('-receiptImage');
        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (['completed', 'resolved', 'cancelled', 'refunded'].includes(trade.status)) {
            return res.status(400).json({ success: false, message: 'Trade cannot be cancelled.' });
        }

        if (currentUser && String(currentUser._id) === String(trade.sellerId)) {
            return res.status(403).json({
                success: false,
                message: 'Seller cannot cancel the order directly. Please use "Request for Cancel".'
            });
        }

        const cancelledTrade = await Trade.findOneAndUpdate(
            { _id: req.params.id, status: { $nin: ['completed', 'resolved', 'cancelled', 'refunded'] } },
            {
                $set: { status: 'cancelled' },
                $push: {
                    messages: {
                        senderId: 'system',
                        senderName: 'System',
                        text: 'This trade was cancelled by the buyer. Full USDT (with 0 fee deducted) has been returned to the market ad.',
                        isSystem: true,
                        createdAt: new Date()
                    }
                }
            },
            { new: true, select: '-receiptImage' }
        );

        if (cancelledTrade) {
            await refundEscrowOnCancel(cancelledTrade);

            notifyUser({
                userId: cancelledTrade.sellerId,
                email: cancelledTrade.sellerEmail,
                title: `Trade #${cancelledTrade.tradeNumber} Cancelled`,
                message: `Trade #${cancelledTrade.tradeNumber} was cancelled by the buyer. Escrowed USDT has been returned.`,
                type: 'trade',
                link: `trades.html?tradeId=${cancelledTrade._id}`
            });
            notifyUser({
                userId: cancelledTrade.buyerId,
                email: cancelledTrade.buyerEmail,
                title: `Trade #${cancelledTrade.tradeNumber} Cancelled`,
                message: `You cancelled Trade #${cancelledTrade.tradeNumber}.`,
                type: 'trade',
                link: `trades.html?tradeId=${cancelledTrade._id}`
            });
        }

        adsCacheData = null;
        tradeStatsCache.clear();
        res.json({ success: true, serverTime: Date.now(), trade: attachAccurateTimerData(cancelledTrade || trade, req) });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error cancelling trade.' });
    }
});

// 7B. Request for Cancel
app.post('/api/trades/:id/request-cancel', verifyToken, async (req, res) => {
    try {
        const trade = await Trade.findById(req.params.id).select('-receiptImage');
        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (['completed', 'resolved', 'cancelled', 'refunded'].includes(trade.status)) {
            return res.status(400).json({ success: false, message: 'Trade is already finished.' });
        }

        trade.messages.push({
            senderId: 'system',
            senderName: 'System',
            text: `⚠️ Seller (${trade.sellerName}) has requested to cancel this order. Buyer, if you have not transferred the payment yet, please click "Cancel Order".`,
            isSystem: true,
            createdAt: new Date()
        });

        await trade.save();

        notifyUser({
            userId: trade.buyerId,
            email: trade.buyerEmail,
            title: `Cancellation Requested — Trade #${trade.tradeNumber}`,
            message: `Seller (${trade.sellerName}) requested to cancel Trade #${trade.tradeNumber}. If you haven't paid yet, you may cancel the order.`,
            type: 'trade',
            link: `trades.html?tradeId=${trade._id}`
        });

        res.json({ success: true, serverTime: Date.now(), trade: attachAccurateTimerData(trade, req), message: 'Cancellation request sent to the buyer!' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error requesting cancellation.' });
    }
});

// 8. ⚡ Apply for Dispute ⚡
app.post('/api/trades/:id/dispute', verifyToken, async (req, res) => {
    try {
        // ⚡ ተጠቃሚው የሚጽፈውን መረጃ (Reason) ከ Frontend እንቀበላለን ⚡
        const { reason, disputeReason, message } = req.body; 
        const customReason = (reason || disputeReason || message || '').trim();

        const currentUser = await resolveUserFromRequest(req);
        const trade = await Trade.findById(req.params.id).select('-receiptImage');
        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (['disputed', 'completed', 'cancelled', 'resolved', 'refunded'].includes(trade.status)) {
            return res.json({ success: true, trade: attachAccurateTimerData(trade, req), message: 'Dispute is already active or resolved.' });
        }

        const callerId = currentUser ? String(currentUser._id) : String(req.body.userId || '');
        const callerEmail = String((currentUser && currentUser.email) || req.body.email || '').toLowerCase().trim();

        let isSeller = false;
        if (callerId && trade.sellerId && String(trade.sellerId) === callerId) {
            isSeller = true;
        } else if (callerEmail && trade.sellerEmail && String(trade.sellerEmail).toLowerCase() === callerEmail) {
            isSeller = true;
        } else if (req.body.role === 'seller') {
            isSeller = true;
        }

        const applicantRole = isSeller ? 'Seller' : 'Buyer';
        const applicantName = isSeller ? (trade.sellerName || 'Seller') : (trade.buyerName || 'Buyer');

        trade.status = 'disputed';
        trade.disputeOpenedBy = applicantRole.toLowerCase();
        
        // 🔥 የደንበኛውን ትክክለኛ ምክንያት አድሚን ፓኔል ላይ እንዲታይ ሴቭ እናደርጋለን 🔥
        if (customReason) {
            trade.disputeReason = `${applicantRole} (${applicantName}) applied for dispute. Reason: ${customReason}`;
        } else {
            trade.disputeReason = `${applicantRole} (${applicantName}) applied for dispute.`;
        }

        trade.messages.push({
            senderId: 'system',
            senderName: 'System',
            text: `⚖️ ${applicantRole} (${applicantName}) applied for a dispute! ${customReason ? `Reason: ${customReason}. ` : ''}Chat history and payment receipt have been forwarded to the TBR Admin Dispute Room.`,
            isSystem: true,
            createdAt: new Date()
        });

        await trade.save();

        notifyUser({
            userId: isSeller ? trade.buyerId : trade.sellerId,
            email: isSeller ? trade.buyerEmail : trade.sellerEmail,
            title: `Dispute Opened — Trade #${trade.tradeNumber}`,
            message: `${applicantRole} (${applicantName}) applied for a dispute on Trade #${trade.tradeNumber}. Admin is reviewing the trade.`,
            type: 'dispute',
            link: `trades.html?tradeId=${trade._id}`
        });

        res.json({
            success: true,
            trade: attachAccurateTimerData(trade, req),
            appliedBy: applicantRole.toLowerCase(),
            message: 'You have applied for dispute successfully!'
        });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error opening dispute.' });
    }
});

// 9. Send Chat Message or Image
app.post('/api/trades/:id/messages', verifyToken, async (req, res) => {
    try {
        const { text, image } = req.body;
        const currentUser = await resolveUserFromRequest(req);
        const trade = await Trade.findById(req.params.id).select('-receiptImage');
        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        if (['cancelled', 'refunded'].includes(trade.status)) {
            return res.status(400).json({ success: false, message: 'Chat is closed for cancelled/refunded trades.' });
        }

        const senderIdStr = currentUser ? String(currentUser._id) : String(trade.buyerId);
        const isBuyer = String(trade.buyerId) === senderIdStr;
        const senderName = isBuyer ? trade.buyerName : trade.sellerName;

        trade.messages.push({
            senderId: senderIdStr,
            senderName,
            text: text || '',
            image: image || '',
            isSystem: false,
            createdAt: new Date()
        });

        await trade.save();
        const formattedTrade = attachAccurateTimerData(trade, req);
        res.json({ success: true, trade: formattedTrade, messages: formattedTrade.messages });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error sending message.' });
    }
});

// ============================================================================
// ⚡ 10. ULTRA-FAST ADMIN DISPUTE ROOM & IMAGE STREAMING ENDPOINTS ⚡
// ============================================================================

app.get('/api/admin/trade-receipt/:tradeId', async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.tradeId)) return res.status(404).end();
        const tr = await Trade.findById(req.params.tradeId).select('receiptImage').lean();
        const raw = tr && tr.receiptImage ? String(tr.receiptImage).trim() : '';
        if (!raw) return res.status(404).end();

        res.setHeader('Cache-Control', 'public, max-age=86400');
        if (raw.startsWith('data:image')) {
            const matches = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (matches && matches[2]) {
                res.setHeader('Content-Type', matches[1]);
                return res.send(Buffer.from(matches[2], 'base64'));
            }
        }
        return res.redirect(raw);
    } catch (e) {
        res.status(404).end();
    }
});

app.get('/api/admin/trade-msg-image/:tradeId/:msgIndex', async (req, res) => {
    try {
        const { tradeId, msgIndex } = req.params;
        if (!mongoose.Types.ObjectId.isValid(tradeId)) return res.status(404).end();
        const tr = await Trade.findById(tradeId).select('messages').lean();
        const idx = parseInt(msgIndex, 10);
        if (!tr || !Array.isArray(tr.messages) || !tr.messages[idx] || !tr.messages[idx].image) {
            return res.status(404).end();
        }

        const raw = String(tr.messages[idx].image).trim();
        res.setHeader('Cache-Control', 'public, max-age=86400');
        if (raw.startsWith('data:image')) {
            const matches = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (matches && matches[2]) {
                res.setHeader('Content-Type', matches[1]);
                return res.send(Buffer.from(matches[2], 'base64'));
            }
        }
        return res.redirect(raw);
    } catch (e) {
        res.status(404).end();
    }
});

app.get('/api/admin/escrow-disputes', verifyAdminToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        const disputes = await Trade.find({
            $or: [
                { status: { $in: ['disputed', 'payment_sent', 'funds_locked', 'resolved', 'refunded'] } },
                { disputeReason: { $exists: true, $ne: '' } }
            ]
        })
        .select('-receiptImage -buyerAvatar -sellerAvatar')
        .sort({ createdAt: -1 })
        .limit(40)
        .lean();

        const formattedDisputes = disputes.map(d => {
            const msgs = Array.isArray(d.messages) ? d.messages : [];

            const hasRefundMsg = msgs.some(m =>
                (m.isSystem || m.senderId === 'admin' || m.senderId === 'system') &&
                (String(m.text).includes('refunded to the Seller') || String(m.text).includes('refunded to Seller') || String(m.text).includes('Winner: Seller'))
            );
            const hasReleaseMsg = msgs.some(m =>
                (m.isSystem || m.senderId === 'admin' || m.senderId === 'system') &&
                (String(m.text).includes('released to the Buyer') || String(m.text).includes('Released') || String(m.text).includes('Winner: Buyer'))
            );

            const isRefunded = d.status === 'refunded' || hasRefundMsg || (d.status === 'cancelled' && d.disputeReason);
            const isResolved = !isRefunded && (d.status === 'resolved' || hasReleaseMsg || (d.status === 'completed' && d.disputeReason));

            const cleanMessages = msgs.map((m, idx) => {
                const cleanText = String(m.text || '').replace(/<br>\s*<img[^>]*>/gi, '').replace(/<img[^>]*>/gi, '').trim();
                const isInitialReceiptMsg = cleanText.startsWith('Payment receipt uploaded (');

                return {
                    _id: m._id,
                    senderId: m.senderId,
                    senderName: m.senderName,
                    text: cleanText,
                    image: (m.image && !isInitialReceiptMsg) ? `/api/admin/trade-msg-image/${d._id}/${idx}` : '',
                    isSystem: Boolean(m.isSystem),
                    createdAt: m.createdAt
                };
            });

            return {
                ...d,
                status: isRefunded ? 'refunded' : (isResolved ? 'resolved' : d.status),
                disputeStatus: isRefunded ? 'REFUNDED' : (isResolved ? 'RESOLVED' : 'DISPUTED'),
                actionLocked: isResolved || isRefunded,
                receiptImage: `/api/admin/trade-receipt/${d._id}`,
                messages: cleanMessages
            };
        });

        res.json({ success: true, data: formattedDisputes });
    } catch (error) {
        console.error("Escrow Disputes Error:", error);
        res.status(500).json({ success: false, data: [] });
    }
});

app.post('/api/admin/escrow-action', verifyAdminToken, async (req, res) => {
    try {
        const { tradeId, action } = req.body;
        const trade = await Trade.findById(tradeId).select('-receiptImage');
        if (!trade) return res.status(404).json({ success: false, message: 'Trade not found.' });

        const alreadyDone = ['completed', 'cancelled', 'resolved', 'refunded'].includes(trade.status) ||
            (Array.isArray(trade.messages) && trade.messages.some(m => m.isSystem && (String(m.text).includes('Dispute Resolved by Admin') || String(m.text).includes('Admin resolved dispute'))));

        if (alreadyDone) {
            return res.status(400).json({
                success: false,
                message: 'This trade dispute has already been resolved/refunded and is locked.'
            });
        }

        if (action === 'release') {
            const baseUsdt = Number(trade.usdtAmount || 0);
            const feePct = Number(trade.feePercent || 0.5);
            const feeRate = feePct / 100;

            const buyerFee = Number(trade.buyerFeeUsdt) > 0 ? Number(trade.buyerFeeUsdt) : Number((baseUsdt * feeRate).toFixed(6));
            const sellerFee = Number(trade.sellerFeeUsdt) > 0 ? Number(trade.sellerFeeUsdt) : Number((baseUsdt * feeRate).toFixed(6));
            const totalPlatformFee = Number((buyerFee + sellerFee).toFixed(6));

            const sellerLockedTotal = Number(trade.sellerTotalDeductedUsdt || (baseUsdt + sellerFee));
            const netUsdtToCreditBuyer = Number(trade.netUsdt || Math.max(0, baseUsdt - buyerFee));

            const sellerDoc = await User.findById(trade.sellerId).select('balance lockedBalance');
            if (sellerDoc) {
                sellerDoc.lockedBalance = Math.max(0, Number(((sellerDoc.lockedBalance || 0) - sellerLockedTotal).toFixed(6)));
                await sellerDoc.save();
            }

            await User.findByIdAndUpdate(trade.buyerId, {
                $inc: { balance: Number(netUsdtToCreditBuyer.toFixed(6)) }
            });

            try {
                await Transaction.create({
                    userId: trade.buyerId,
                    email: trade.buyerEmail,
                    type: 'p2p_trade',
                    amount: baseUsdt,
                    fee: totalPlatformFee,
                    status: 'completed'
                });
            } catch (txErr) {}

            trade.buyerFeeUsdt = buyerFee;
            trade.sellerFeeUsdt = sellerFee;
            trade.totalPlatformFeeUsdt = totalPlatformFee;
            trade.status = 'completed';
            trade.resolvedByAdmin = true;
            trade.disputeWinner = 'buyer';
            trade.resolvedAt = new Date();
            trade.disputeReason = trade.disputeReason || 'Resolved by Admin';

            trade.messages.push({
                senderId: 'admin',
                senderName: 'Admin',
                text: `⚖️ Dispute Resolved by Admin — Winner: Buyer (${trade.buyerName}) | Loser: Seller (${trade.sellerName}). ${netUsdtToCreditBuyer.toFixed(2)} USDT has been released to the Buyer.`,
                isSystem: true,
                createdAt: new Date()
            });
            await trade.save();
            adsCacheData = null;
            tradeStatsCache.clear();

            notifyUser({
                userId: trade.buyerId,
                email: trade.buyerEmail,
                title: `Dispute Resolved — Trade #${trade.tradeNumber}`,
                message: `Admin resolved the dispute in your favor! ${netUsdtToCreditBuyer.toFixed(2)} USDT has been credited to your wallet.`,
                type: 'dispute',
                link: `trades.html?tradeId=${trade._id}`
            });
            notifyUser({
                userId: trade.sellerId,
                email: trade.sellerEmail,
                title: `Dispute Resolved — Trade #${trade.tradeNumber}`,
                message: `Admin resolved Trade #${trade.tradeNumber} and released ${netUsdtToCreditBuyer.toFixed(2)} USDT to the Buyer.`,
                type: 'dispute',
                link: `trades.html?tradeId=${trade._id}`
            });

            return res.json({ success: true, status: 'resolved', trade: attachAccurateTimerData(trade, req), message: 'Resolved: Escrow USDT released to Buyer!' });
        } else {
            await refundEscrowOnCancel(trade);
            trade.status = 'cancelled';
            trade.resolvedByAdmin = true;
            trade.disputeWinner = 'seller';
            trade.resolvedAt = new Date();
            trade.disputeReason = trade.disputeReason || 'Refunded by Admin';

            trade.messages.push({
                senderId: 'admin',
                senderName: 'Admin',
                text: `⚖️ Dispute Resolved by Admin — Winner: Seller (${trade.sellerName}) | Loser: Buyer (${trade.buyerName}). Order closed and escrowed USDT has been refunded to the Seller.`,
                isSystem: true,
                createdAt: new Date()
            });
            await trade.save();
            adsCacheData = null;
            tradeStatsCache.clear();

            notifyUser({
                userId: trade.sellerId,
                email: trade.sellerEmail,
                title: `Dispute Refunded — Trade #${trade.tradeNumber}`,
                message: `Admin resolved the dispute in your favor! Your escrowed USDT has been refunded.`,
                type: 'dispute',
                link: `trades.html?tradeId=${trade._id}`
            });
            notifyUser({
                userId: trade.buyerId,
                email: trade.buyerEmail,
                title: `Dispute Closed — Trade #${trade.tradeNumber}`,
                message: `Admin reviewed Trade #${trade.tradeNumber} and refunded the escrowed USDT to the Seller.`,
                type: 'dispute',
                link: `trades.html?tradeId=${trade._id}`
            });

            return res.json({ success: true, status: 'refunded', trade: attachAccurateTimerData(trade, req), message: 'Refunded: Escrow USDT returned to Seller!' });
        }
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error resolving dispute.' });
    }
});

// ============================================================================
// 🏆 LEADERBOARD / TOP TRADERS API (BACKGROUND CALCULATION - INSTANT LOAD) 🏆
// ============================================================================
let leaderboardCache = [];

async function calculateLeaderboardBackground() {
    try {
        const allTrades = await Trade.find({ status: { $in: ['completed', 'resolved', 'released', 'cancelled', 'refunded'] } })
            .select('buyerId sellerId status usdtAmount disputeWinner')
            .lean();

        const userStats = {};
        allTrades.forEach(tr => {
            const isComp = ['completed', 'resolved', 'released'].includes(String(tr.status).toLowerCase());
            const amt = Number(tr.usdtAmount || 0);

            const addStat = (uid, isBuyer) => {
                if (!uid) return;
                const idStr = String(uid);
                if (!userStats[idStr]) userStats[idStr] = { completed: 0, cancelled: 0, volume: 0, disputesLost: 0 };
                
                if (isComp) {
                    userStats[idStr].completed += 1;
                    userStats[idStr].volume += amt;
                } else if (tr.status === 'cancelled' || tr.status === 'refunded') {
                    userStats[idStr].cancelled += 1;
                }
            };

            addStat(tr.buyerId, true);
            addStat(tr.sellerId, false);
        });

        const rankedList = Object.entries(userStats)
            .map(([uid, stats]) => {
                const totalFinished = stats.completed + stats.cancelled;
                const rawCompRate = totalFinished > 0 ? Math.round((stats.completed / totalFinished) * 100) : 100;
                
                // 🔥 አዲሱ ማሳደጊያ (+80)
                let finalCompRate = rawCompRate;
                if (totalFinished > 0) {
                    finalCompRate = Math.floor(80 + (rawCompRate * 0.20));
                }

                return {
                    userId: uid,
                    volume: Number(stats.volume.toFixed(2)),
                    tradesCount: stats.completed,
                    completionRate: finalCompRate
                };
            })
            .filter(u => u.volume > 0 || u.tradesCount > 0)
            .sort((a, b) => b.volume - a.volume)
            .slice(0, 15);

        const userIds = rankedList.map(u => u.userId);
        const usersInfo = await User.find({ _id: { $in: userIds } })
            .select('fullName traderUsername email userId numericId kycStatus lastActive avatar')
            .lean();

        const now = Date.now();
        leaderboardCache = rankedList.map((rank, index) => {
            const uInfo = usersInfo.find(u => String(u._id) === String(rank.userId)) || {};
            
            const rawUsername = (uInfo.traderUsername || '').trim().replace(/^@+/, '');
            let displayName = rawUsername;

            if (!displayName) {
                if (uInfo.userId && String(uInfo.userId).startsWith('TBR-')) {
                    displayName = uInfo.userId;
                } else if (uInfo.numericId) {
                    displayName = 'TBR-' + String(uInfo.numericId).padStart(6, '0');
                } else {
                    displayName = `TBR-${String(index + 1).padStart(6, '0')}`;
                }
            }
            
            return {
                rank: index + 1,
                userId: rank.userId,
                name: displayName,
                traderUsername: rawUsername,
                tbrId: uInfo.userId || '',
                kycStatus: uInfo.kycStatus || 'unverified',
                avatar: getFastAvatarUrl(rank.userId),
                isOnline: uInfo.lastActive ? (now - new Date(uInfo.lastActive).getTime() <= 10 * 60 * 1000) : false,
                volume: rank.volume,
                tradesCount: rank.tradesCount,
                completionRate: `${rank.completionRate}%`
            };
        });
    } catch (error) {}
}

// ሰርቨሩ ሲነሳ ወዲያውኑ 1 ጊዜ ያሰላል፣ ከዛ በኋላ በየ 5 ደቂቃው ራሱ ያሰላል
setTimeout(calculateLeaderboardBackground, 5000);
setInterval(calculateLeaderboardBackground, 5 * 60 * 1000);

// API-ው ዳታውን በቅጽበት (በ 0ms) ይመልሳል
app.get('/api/leaderboard', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: leaderboardCache });
});

// ============================================================================
// 🔔 NOTIFICATION ENDPOINTS (LATEST 5 + SEE ALL) 🔔
// ============================================================================
app.get('/api/notifications', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const currentUser = await resolveUserFromRequest(req);
        if (!currentUser) {
            return res.json({ success: true, unreadCount: 0, latestFive: [], allNotifications: [] });
        }

        const orQuery = [{ userId: currentUser._id }];
        if (currentUser.email) {
            orQuery.push({ email: currentUser.email.toLowerCase() });
        }

        const [allNotifications, unreadCount] = await Promise.all([
            Notification.find({ $or: orQuery }).sort({ createdAt: -1 }).limit(100).lean(),
            Notification.countDocuments({ $or: orQuery, isRead: false })
        ]);

        res.json({
            success: true,
            unreadCount,
            latestFive: allNotifications.slice(0, 5),
            allNotifications
        });
    } catch (e) {
        res.status(500).json({ success: false, unreadCount: 0, latestFive: [], allNotifications: [] });
    }
});

app.post('/api/notifications/mark-read', async (req, res) => {
    try {
        const currentUser = await resolveUserFromRequest(req);
        if (!currentUser) return res.json({ success: false });

        const orQuery = [{ userId: currentUser._id }];
        if (currentUser.email) orQuery.push({ email: currentUser.email.toLowerCase() });

        await Notification.updateMany({ $or: orQuery, isRead: false }, {$set: { isRead: true } });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false });
    }
});

app.get('/favicon.ico', (req, res) => {
    res.sendFile(path.join(publicPath, 'logo.png'), (err) => { if (err) res.status(204).end(); });
});

app.get('/api/user/profile/:username', async (req, res) => {
    try {
        let username = req.params.username.trim().replace(/^@+/, '');
        
        const allTrades = await Trade.find({ 
            $or: [
                { buyerName: { $regex: new RegExp('^' + username + '$', 'i') } }, 
                { sellerName: { $regex: new RegExp('^' + username + '$', 'i') } }
            ] 
        });

        const completedTrades = allTrades.filter(t => ['completed', 'resolved', 'released'].includes(t.status));
        const cancelledTrades = allTrades.filter(t => ['cancelled', 'refunded'].includes(t.status));
        const totalFinished = completedTrades.length + cancelledTrades.length;
        
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
        
        const last30dTrades = allTrades.filter(t => t.createdAt && new Date(t.createdAt) >= thirtyDaysAgo && ['completed', 'resolved', 'released', 'cancelled', 'refunded'].includes(t.status));
        const last30dCompleted = last30dTrades.filter(t => ['completed', 'resolved', 'released'].includes(t.status));

        let rawRate = 100;
        if (last30dTrades.length > 0) {
            rawRate = Math.round((last30dCompleted.length / last30dTrades.length) * 100);
        } else if (totalFinished > 0) {
            rawRate = Math.round((completedTrades.length / totalFinished) * 100);
        }

        // 🔥 አዲሱ ማሳደጊያ (+80)
        let finalRate = rawRate;
        if (totalFinished > 0 || last30dTrades.length > 0) {
            finalRate = Math.floor(80 + (rawRate * 0.20));
        }

        res.json({
            success: true,
            username: username,
            totalTrades: totalFinished > 0 ? totalFinished : 1,
            completedTrades: completedTrades.length,
            thirtyDayTrades: last30dTrades.length,
            thirtyDayCompleted: last30dCompleted.length > 0 ? last30dCompleted.length : (completedTrades.length > 0 ? completedTrades.length : 1),
            completionRate: finalRate + '%',
            followers: Math.floor(Math.random() * 40) + 15, 
            avgReleaseTime: '12 min'
        });
    } catch (error) {
        console.error('Profile stats error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// ============================================================================
// ⏱️ AUTO-CANCEL EXPIRED TRADES BACKGROUND WORKER (RUNS EVERY 30 SECONDS) ⏱️
// ============================================================================
setInterval(async () => {
    try {
        const now = Date.now();

        // 1. ሰዓታቸው ያለቀባቸው ግን እስካሁን ማስጠንቀቂያ ያልተሰጣቸው ትሬዶች (+2 ደቂቃ ማራዘሚያ)
        const expiredUnwarned = await Trade.find({
            status: 'funds_locked',
            warningExtended: false,
            expiresAt: { $lt: new Date(now) }
        });

        for (let trade of expiredUnwarned) {
            trade.warningExtended = true;
            trade.expiresAt = new Date(now + 2 * 60 * 1000); // 2 ደቂቃ ተጨማሪ ተሰጠ
            trade.messages.push({
                senderId: 'system',
                senderName: 'System',
                text: '⚠️ Warning: Payment window expired! 2 extra minutes granted. Please complete payment or order will cancel.',
                isSystem: true,
                createdAt: new Date()
            });
            await trade.save();
        }

        // 2. የተሰጣቸው የ 2 ደቂቃ ማስጠንቀቂያ ሰዓት ያለቀባቸውን ትሬዶች አውቶማቲካሊ Cancel ማድረግ
        const expiredWarned = await Trade.find({
            status: 'funds_locked',
            warningExtended: true,
            expiresAt: { $lt: new Date(now) }
        });

        for (let trade of expiredWarned) {
            trade.status = 'cancelled';
            trade.messages.push({
                senderId: 'system',
                senderName: 'System',
                text: 'Trade automatically cancelled by the system due to timeout. Escrow refunded safely.',
                isSystem: true,
                createdAt: new Date()
            });
            await trade.save();

            // ብሩን ወደ ሻጩ ወይም ወደ ማርኬቱ መመለስ (Refund)
            await refundEscrowOnCancel(trade);

            // ለሻጭ እና ገዢ ኖቲፊኬሽን መላክ
            notifyUser({
                userId: trade.sellerId,
                email: trade.sellerEmail,
                title: `Trade #${trade.tradeNumber} Cancelled`,
                message: `Trade #${trade.tradeNumber} was automatically cancelled due to timeout. Escrowed USDT has been returned.`,
                type: 'trade',
                link: `trades.html?tradeId=${trade._id}`
            });
            notifyUser({
                userId: trade.buyerId,
                email: trade.buyerEmail,
                title: `Trade #${trade.tradeNumber} Cancelled`,
                message: `Trade #${trade.tradeNumber} was automatically cancelled because the payment window expired.`,
                type: 'trade',
                link: `trades.html?tradeId=${trade._id}`
            });
        }

        // ማርኬቱ ላይ ለውጥ ስለተፈጠረ Cache-ውን አፅዳ
        if (expiredWarned.length > 0) {
            adsCacheData = null;
            if (typeof tradeStatsCache !== 'undefined') tradeStatsCache.clear();
        }

    } catch (error) {
        console.error("Background Auto-Cancel Error:", error.message);
    }
}, 30 * 1000); // በየ 30 ሰከንዱ ይሰራል

// TBR VIRTUAL CARD ROUTES (ADMIN APPROVAL FLOW)
const KRIPICARD_URL = process.env.KRIPICARD_BASE_URL || 'https://appapi.kripicard.com';
const KRIPICARD_KEY = process.env.KRIPICARD_API_KEY || '2b24d03c41798f709f75201f9db80d68e6bc4456';
const KRIPICARD_BIN = process.env.KRIPICARD_DEFAULT_BIN || '441357';

function verifyCardAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ success: false, message: 'Unauthorized.' });

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) return res.status(403).json({ success: false, message: 'Session expired.' });
    req.user = decoded;
    next();
  });
}

// 1. User: Get My Cards, Wallet Balance, KYC Status & Verified Name
app.get('/api/cards/my-cards', verifyCardAuth, async (req, res) => {
  try {
    const userId = req.user.id || req.user._id || req.user.userId;
    const [cards, user] = await Promise.all([
      VirtualCard.find({
        userId,
        status: { $nin: ['deleted', 'refunded'] }
      }).sort({ createdAt: -1 }),
      User.findById(userId)
    ]);

    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    const walletBalance = Number((user.usdtBalance !== undefined ? user.usdtBalance : user.balance) || 0);
    const kycStr = String(user.kycStatus || '').toLowerCase();
    const isVerified = user.isVerified === true || kycStr === 'verified' || kycStr === 'approved';
    const verifiedName = (user.fullName || user.kycFullName || user.legalName || user.name || '').trim();

    res.json({
      success: true,
      cards,
      walletBalance,
      isVerified,
      verifiedName
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to load cards.' });
  }
});

// 2. User: Submit Card Request (Atomic Double-Spend Protected & Profitable Fee)
app.post('/api/cards/create', verifyToken, financeLimiter, async (req, res) => {
  try {
    const userId = req.user.id;
    const { name_on_card, dateOfBirth, amount } = req.body;
    const totalDeductUsdt = Number(amount || 18);

    if (isNaN(totalDeductUsdt) || totalDeductUsdt < 18) {
      return res.status(400).json({ success: false, message: 'Minimum amount is $18.00 USDT.' });
    }

    const totalFee = Number((6.50 + totalDeductUsdt * 0.05).toFixed(2));
    const netCardBalanceUsd = Number((totalDeductUsdt - totalFee).toFixed(2));

    if (netCardBalanceUsd < 10) {
      return res.status(400).json({ success: false, message: 'Minimum amount is $18.00 USDT.' });
    }

    const existingCard = await VirtualCard.findOne({
      userId,
      status: { $in: ['active', 'pending_approval', 'pending'] }
    });
    if (existingCard) {
      return res.status(400).json({ success: false, message: 'You already have an active or pending TBR Virtual Card.' });
    }

    // ATOMIC LOCK: በ 1 ሰከንድ ውስጥ 2 ጥያቄ ቢላክ አንዱ ብቻ ባላንስ ይቀንሳል!
    const updatedUser = await User.findOneAndUpdate(
      {
        _id: userId,
        isBanned: { $ne: true },
        $or: [{ isVerified: true }, { kycStatus: { $in: ['verified', 'approved'] } }],
        balance: { $gte: totalDeductUsdt }
      },
      { $inc: { balance: -totalDeductUsdt } },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(400).json({ success: false, message: 'Insufficient TBR USDT balance or account not verified.' });
    }

    const dbVerifiedName = (updatedUser.fullName || '').trim();
    const finalCardName = dbVerifiedName || (name_on_card ? sanitizeText(name_on_card.trim()) : '');

    if (finalCardName.length < 2) {
      await User.updateOne({ _id: userId }, { $inc: { balance: totalDeductUsdt } });
      return res.status(400).json({ success: false, message: 'Verified full name not found on your profile.' });
    }

    const newRequest = await VirtualCard.create({
      userId: updatedUser._id,
      userEmail: updatedUser.email,
      bin: KRIPICARD_BIN,
      name_on_card: finalCardName,
      dateOfBirth: sanitizeText(dateOfBirth || '1998-01-01'),
      status: 'pending_approval',
      requested_amount_usd: netCardBalanceUsd,
      issuance_fee_usdt: totalFee,
      total_charged_tbr_usdt: totalDeductUsdt
    });

    return res.json({
      success: true,
      message: `Card request submitted! $${totalDeductUsdt.toFixed(2)} USDT deducted ($${netCardBalanceUsd.toFixed(2)} USD will load to card after Admin approval).`,
      card: newRequest
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error submitting card request.' });
  }
});

// 3. User: Top-up Active Card
app.post('/api/cards/fund', verifyCardAuth, async (req, res) => {
  try {
    const userId = req.user.id || req.user._id || req.user.userId;
    const { cardId, amount } = req.body;
    const totalDeduct = Number(amount);

    if (!totalDeduct || totalDeduct < 12) {
      return res.status(400).json({ success: false, message: 'Minimum top-up amount is $12 USDT.' });
    }

    const card = await VirtualCard.findOne({ _id: cardId, userId, status: 'active' });
    if (!card || !card.card_id) {
      return res.status(404).json({ success: false, message: 'Active card not found.' });
    }

    const user = await User.findById(userId);
    const balanceField = user.usdtBalance !== undefined ? 'usdtBalance' : 'balance';
    const currentBalance = Number(user[balanceField] || 0);

    if (totalDeduct > currentBalance) {
      return res.status(400).json({
        success: false,
        message: `Insufficient USDT. Available: $${currentBalance.toFixed(2)} USDT.`
      });
    }

    const providerFee = Number((1.00 + totalDeduct * 0.04).toFixed(2));
    const netLoadAmount = Number((totalDeduct - providerFee).toFixed(2));

    user[balanceField] = Number((currentBalance - totalDeduct).toFixed(2));
    await user.save();

    const response = await axios.post(`${KRIPICARD_URL}/api/external/cards/fundcard`, {
      api_key: KRIPICARD_KEY,
      card_id: card.card_id,
      amount: netLoadAmount
    }, { validateStatus: (s) => s < 500 });

    if ((response.status === 200 || response.status === 202) && response.data.success) {
      return res.json({ success: true, message: `$${netLoadAmount.toFixed(2)} USD added to your TBR Card!` });
    }

    user[balanceField] = Number((user[balanceField] + totalDeduct).toFixed(2));
    await user.save();
    return res.status(400).json({ success: false, message: response.data.message || 'Top-up failed. Funds returned.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error topping up card.' });
  }
});

// 4. User: Get Card Details
app.get('/api/cards/details/:id', verifyCardAuth, async (req, res) => {
  try {
    const userId = req.user.id || req.user._id || req.user.userId;
    const card = await VirtualCard.findOne({ _id: req.params.id, userId });
    if (!card) return res.status(404).json({ success: false, message: 'Card not found.' });

    if (card.status === 'pending_approval') {
      return res.json({
        success: true,
        status: 'pending_approval',
        name_on_card: card.name_on_card,
        requested_amount_usd: card.requested_amount_usd
      });
    }

    if (card.status === 'rejected') {
      return res.json({
        success: true,
        status: 'rejected',
        name_on_card: card.name_on_card,
        total_charged_tbr_usdt: card.total_charged_tbr_usdt
      });
    }

    if (card.status === 'pending' && !card.card_id && card.order_id) {
      const statusRes = await axios.post(`${KRIPICARD_URL}/api/external/cards/request-status`, {
        api_key: KRIPICARD_KEY,
        order_id: card.order_id
      });
      if (statusRes.data.status === 'completed' && statusRes.data.card_id) {
        card.card_id = statusRes.data.card_id;
        card.status = 'active';
        await card.save();
      } else {
        return res.json({ success: true, status: 'pending', name_on_card: card.name_on_card });
      }
    }

    const detailsRes = await axios.post(`${KRIPICARD_URL}/api/external/cards/carddetails`, {
      api_key: KRIPICARD_KEY,
      card_id: card.card_id
    });

    if (detailsRes.data.success) {
      if (!card.last4 && detailsRes.data.card_number) {
        card.last4 = detailsRes.data.card_number.slice(-4);
        await card.save();
      }
      return res.json({
        success: true,
        name_on_card: card.name_on_card,
        card_number: detailsRes.data.card_number,
        expiry: detailsRes.data.expiry,
        cvv: detailsRes.data.cvv,
        balance: detailsRes.data.balance,
        status: detailsRes.data.status
      });
    }
    res.status(400).json({ success: false, message: 'Could not load card secrets.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error fetching card details.' });
  }
});

// 5. Admin: List All Card Requests
app.get('/api/admin/card-requests', verifyAdminToken, async (req, res) => {
  try {
    const requests = await VirtualCard.find()
      .populate('userId', 'fullName name email usdtBalance balance isVerified kycStatus')
      .sort({ createdAt: -1 });
    res.json({ success: true, requests });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to load card requests.' });
  }
});

// 6. Admin: Approve & Issue Card (Automatically upgrades old BIN to supported 441357)
app.post('/api/admin/card-requests/:id/approve', verifyAdminToken, async (req, res) => {
  try {
    const cardReq = await VirtualCard.findById(req.params.id);
    if (!cardReq) return res.status(404).json({ success: false, message: 'Request not found.' });
    if (cardReq.status !== 'pending_approval') {
      return res.status(400).json({ success: false, message: 'This request is already processed.' });
    }

    const user = await User.findById(cardReq.userId);
    const loadAmount = Number(cardReq.requested_amount_usd || 10.40);
    const validBins = ['441357', '49387520', '493728', '474613'];
    const selectedBin = validBins.includes(String(cardReq.bin)) ? cardReq.bin : KRIPICARD_BIN;

    const response = await axios.post(`${KRIPICARD_URL}/api/external/cards/createcard`, {
      api_key: KRIPICARD_KEY,
      bin: selectedBin,
      amount: loadAmount,
      name_on_card: cardReq.name_on_card,
      email: cardReq.userEmail || (user && user.email) || 'user@tbrexchange.com',
      dateOfBirth: cardReq.dateOfBirth || '1998-01-01'
    }, { validateStatus: (s) => s < 500 });

    const data = response.data;

    if (response.status === 200 && data.success) {
      cardReq.bin = selectedBin;
      cardReq.card_id = data.card_id;
      cardReq.last4 = data.last_4;
      cardReq.status = 'active';
      await cardReq.save();
      return res.json({ success: true, message: `Approved! $${loadAmount} virtual card issued to user.` });
    }

    if (response.status === 202 && data.pending) {
      cardReq.bin = selectedBin;
      cardReq.order_id = data.order_id;
      cardReq.reference = data.reference;
      cardReq.status = 'pending';
      await cardReq.save();
      return res.json({ success: true, message: 'Approved! Card issuance is queued at provider.' });
    }

    return res.status(400).json({ success: false, message: data.message || 'Kripicard failed to issue card.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error approving card request.' });
  }
});

// 7. Admin: Reject & Refund Exact Deducted Amount
app.post('/api/admin/card-requests/:id/reject', verifyAdminToken, async (req, res) => {
  try {
    const cardReq = await VirtualCard.findById(req.params.id);
    if (!cardReq) return res.status(404).json({ success: false, message: 'Request not found.' });
    if (cardReq.status !== 'pending_approval') {
      return res.status(400).json({ success: false, message: 'Already processed.' });
    }

    const refundAmount = Number(cardReq.total_charged_tbr_usdt || 12.00);
    cardReq.status = 'rejected';
    await cardReq.save();

    const user = await User.findById(cardReq.userId);
    if (user) {
      const balanceField = user.usdtBalance !== undefined ? 'usdtBalance' : 'balance';
      user[balanceField] = Number(((user[balanceField] || 0) + refundAmount).toFixed(2));
      await user.save();
    }

    res.json({ success: true, message: `Request rejected and $${refundAmount.toFixed(2)} USDT refunded to user.` });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error rejecting request.' });
  }
});

app.listen(PORT, () => {
    console.log(`TBR Exchange Server is running on port ${PORT} 🚀`);
});