import QRCode from "qrcode";

/** The permanent customer link that the QR code opens. One env var, so a new domain only needs a new QR. */
export const customerUrl = () => (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

const opts = { errorCorrectionLevel: "M" as const, margin: 2 };

export const qrSvg = (text = customerUrl()) => QRCode.toString(text, { ...opts, type: "svg", color: { dark: "#000000", light: "#ffffff" } });
export const qrPng = (text = customerUrl(), width = 1024) => QRCode.toBuffer(text, { ...opts, type: "png", width });
