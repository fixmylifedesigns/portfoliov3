// src/app/api/contact/route.js
import { NextResponse } from "next/server";
import nodemailer from "nodemailer";
import crypto from "crypto";

// ---- Spam protection -------------------------------------------------------
// 1. Form token: the form fetches a signed timestamp (GET) before submitting.
//    Bots that POST straight to this endpoint don't have one.
// 2. Time trap: humans take more than a few seconds to fill the form.
// 3. Honeypot: a hidden "website" field only bots fill in.
// 4. Gibberish filter: rejects random-case strings like "taPTjHfervIISYYVMqZK".
// Bots get a fake success so they don't learn what tripped them.
const TOKEN_SECRET =
  process.env.CONTACT_FORM_SECRET || process.env.EMAIL_APP_PASSWORD || "";
const MIN_FILL_MS = 3000; // faster than 3s = bot
const MAX_TOKEN_AGE_MS = 24 * 60 * 60 * 1000; // 24h

const sign = (ts) =>
  crypto.createHmac("sha256", TOKEN_SECRET).update(String(ts)).digest("hex");

function checkToken(token) {
  if (typeof token !== "string" || !token.includes(".")) return "invalid";
  const [ts, sig] = token.split(".");
  const expected = sign(ts);
  if (
    !sig ||
    sig.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  ) {
    return "invalid";
  }
  const age = Date.now() - Number(ts);
  if (age < MIN_FILL_MS) return "too_fast";
  if (age > MAX_TOKEN_AGE_MS) return "expired";
  return "ok";
}

// Single Latin "word" with lots of lower→UPPER switches = random bot string.
// (Only checks Latin-letter-only text, so Japanese messages etc. are unaffected.)
function looksLikeGibberish(text) {
  const t = String(text).trim();
  if (!/^[A-Za-z]{8,}$/.test(t)) return false;
  return (t.match(/[a-z][A-Z]/g) || []).length >= 3;
}

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const fakeSuccess = (reason) => {
  console.warn("Contact form spam blocked:", reason);
  return NextResponse.json({ message: "Email sent successfully", success: true });
};

export async function GET() {
  const ts = Date.now();
  return NextResponse.json(
    { token: `${ts}.${sign(ts)}` },
    { headers: { "Cache-Control": "no-store" } }
  );
}
// ---------------------------------------------------------------------------

// Create reusable transporter object using SMTP transport
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_APP_PASSWORD,
  },
});

export async function POST(request) {
  try {
    const { name, email, message, website, token } = await request.json();

    // Input validation
    if (!name || !email || !message) {
      return NextResponse.json(
        { error: "Name, email, and message are required" },
        { status: 400 }
      );
    }

    if (
      String(name).length > 200 ||
      String(email).length > 200 ||
      String(message).length > 5000
    ) {
      return NextResponse.json({ error: "Message is too long" }, { status: 400 });
    }

    // Spam checks
    if (website) return fakeSuccess("honeypot");
    const tokenStatus = checkToken(token);
    if (tokenStatus === "expired") {
      return NextResponse.json(
        { error: "This form expired. Please refresh the page and try again." },
        { status: 400 }
      );
    }
    if (tokenStatus !== "ok") return fakeSuccess(`token ${tokenStatus}`);
    if (looksLikeGibberish(message) || looksLikeGibberish(name)) {
      return fakeSuccess("gibberish");
    }

    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(email);
    const safeMessage = escapeHtml(message).replace(/\n/g, "<br>");

    // Email template
    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: process.env.EMAIL_USER, // Where you want to receive the contact form submissions
      replyTo: String(email).replace(/[\r\n]/g, ""),
      subject: `New Contact Form Submission from ${String(name).replace(/[\r\n]/g, " ")}`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">New Contact Form Submission</h2>
          <p><strong>Name:</strong> ${safeName}</p>
          <p><strong>Email:</strong> ${safeEmail}</p>
          <h3 style="color: #666;">Message:</h3>
          <p style="background-color: #f5f5f5; padding: 15px; border-radius: 5px;">${safeMessage}</p>
          <hr style="border: 1px solid #eee; margin: 20px 0;">
          <p style="color: #666; font-size: 12px;">This email was sent from your irvingduran.dev contact form.</p>
        </div>
      `,
    };

    // Send email
    await transporter.sendMail(mailOptions);
    await transporter.sendMail({...mailOptions, to: "contact@duranirving.com"});

    return NextResponse.json({
      message: "Email sent successfully",
      success: true,
    });
  } catch (error) {
    console.error("Error sending email:", error);
    return NextResponse.json(
      { error: "Failed to send email" },
      { status: 500 }
    );
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic"; // GET must mint a fresh token every time
