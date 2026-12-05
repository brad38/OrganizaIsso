import { getActivityPdfUrl } from "./activity-pdf.js";

export function supportsTopicPdf(type) {
  return !type || type === "Artigo" || type === "Tema";
}

export function splitTopicNotes(notes) {
  const lines = (notes ?? "").split(/\r?\n/);
  const urls = lines.map(line => {
    const value = line.trim();
    return /^https?:\/\/\S+$/i.test(value) ? getActivityPdfUrl(value) : null;
  });
  const pdfUrl = urls.find(Boolean) ?? null;
  return {
    pdfUrl,
    observations: (pdfUrl ? lines.filter((_, index) => urls[index] !== pdfUrl) : lines).join("\n").trim()
  };
}
