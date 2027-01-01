import dataSource from "../../config/database";
import { DthChannel, DthPack } from "../../entities/dth.entity";

export const DTH_SEED_CHANNELS = [
  { code: "ch-starplus-hd", name: "Star Plus HD", channelNumber: 105, category: "Entertainment", language: "Hindi", isHD: true, price: 19, shortCode: "SP", color: "#2563EB" },
  { code: "ch-colors-hd", name: "Colors HD", channelNumber: 112, category: "Entertainment", language: "Hindi", isHD: true, price: 19, shortCode: "CL", color: "#EA580C" },
  { code: "ch-sony-hd", name: "Sony Entertainment HD", channelNumber: 118, category: "Entertainment", language: "Hindi", isHD: true, price: 19, shortCode: "SE", color: "#1D4ED8" },
  { code: "ch-zeetv-hd", name: "Zee TV HD", channelNumber: 121, category: "Entertainment", language: "Hindi", isHD: true, price: 19, shortCode: "ZT", color: "#7C3AED" },
  { code: "ch-sab-hd", name: "Sony SAB HD", channelNumber: 126, category: "Entertainment", language: "Hindi", isHD: true, price: 19, shortCode: "SB", color: "#0891B2" },
  { code: "ch-stargold-hd", name: "Star Gold HD", channelNumber: 311, category: "Movies", language: "Hindi", isHD: true, price: 15, shortCode: "SG", color: "#D97706" },
  { code: "ch-sonymax-hd", name: "Sony MAX HD", channelNumber: 318, category: "Movies", language: "Hindi", isHD: true, price: 15, shortCode: "SM", color: "#0F766E" },
  { code: "ch-zeecinema-hd", name: "Zee Cinema HD", channelNumber: 325, category: "Movies", language: "Hindi", isHD: true, price: 15, shortCode: "ZC", color: "#9333EA" },
  { code: "ch-starmovies-hd", name: "Star Movies HD", channelNumber: 342, category: "Movies", language: "English", isHD: true, price: 15, shortCode: "MV", color: "#DC2626" },
  { code: "ch-hbo-sd", name: "MNX Movies HD", channelNumber: 355, category: "Movies", language: "English", isHD: true, price: 12, shortCode: "MX", color: "#334155" },
  { code: "ch-starsports1-hd", name: "Star Sports 1 HD", channelNumber: 451, category: "Sports", language: "English", isHD: true, price: 19, shortCode: "S1", color: "#2563EB" },
  { code: "ch-starsports1hi-hd", name: "Star Sports 1 Hindi HD", channelNumber: 452, category: "Sports", language: "Hindi", isHD: true, price: 19, shortCode: "SH", color: "#0284C7" },
  { code: "ch-sonyten1-hd", name: "Sony Sports Ten 1 HD", channelNumber: 461, category: "Sports", language: "English", isHD: true, price: 19, shortCode: "T1", color: "#16A34A" },
  { code: "ch-sonyten5-hd", name: "Sony Sports Ten 5 HD", channelNumber: 465, category: "Sports", language: "English", isHD: true, price: 19, shortCode: "T5", color: "#059669" },
  { code: "ch-cn-hd", name: "Cartoon Network HD+", channelNumber: 601, category: "Kids", language: "English", isHD: true, price: 9, shortCode: "CN", color: "#0F172A" },
  { code: "ch-nick-sd", name: "Nickelodeon", channelNumber: 608, category: "Kids", language: "Hindi", isHD: false, price: 6, shortCode: "NK", color: "#F97316" },
  { code: "ch-pogo-sd", name: "Pogo", channelNumber: 614, category: "Kids", language: "Hindi", isHD: false, price: 4.5, shortCode: "PG", color: "#EAB308" },
  { code: "ch-disney-sd", name: "Disney Channel", channelNumber: 620, category: "Kids", language: "Hindi", isHD: false, price: 8, shortCode: "DS", color: "#4F46E5" },
  { code: "ch-aajtak-hd", name: "Aaj Tak HD", channelNumber: 505, category: "News", language: "Hindi", isHD: true, price: 2, shortCode: "AT", color: "#DC2626" },
  { code: "ch-cnbc-hd", name: "CNBC-TV18 Prime HD", channelNumber: 518, category: "News", language: "English", isHD: true, price: 4, shortCode: "CB", color: "#1E40AF" },
  { code: "ch-ndtv-sd", name: "NDTV 24x7", channelNumber: 522, category: "News", language: "English", isHD: false, price: 1, shortCode: "ND", color: "#475569" },
  { code: "ch-natgeo-hd", name: "National Geographic HD", channelNumber: 702, category: "Infotainment", language: "English", isHD: true, price: 10, shortCode: "NG", color: "#CA8A04" },
  { code: "ch-discovery-hd", name: "Discovery HD", channelNumber: 708, category: "Infotainment", language: "English", isHD: true, price: 8, shortCode: "DC", color: "#0369A1" },
  { code: "ch-suntv-hd", name: "Sun TV HD", channelNumber: 801, category: "Regional", language: "Tamil", isHD: true, price: 19, shortCode: "ST", color: "#EA580C" },
  { code: "ch-startelugu-hd", name: "Star Maa HD", channelNumber: 815, category: "Regional", language: "Telugu", isHD: true, price: 19, shortCode: "MA", color: "#BE123C" },
  { code: "ch-zeemarathi-hd", name: "Zee Marathi HD", channelNumber: 830, category: "Regional", language: "Marathi", isHD: true, price: 19, shortCode: "ZM", color: "#6D28D9" },
];

export const DTH_SEED_PACKS = [
  {
    code: "pack-hindi-family-hd",
    name: "Hindi Family HD",
    description: "Top Hindi entertainment, blockbuster movies, kids & news in crisp HD.",
    monthlyPrice: 179,
    channelCount: 68,
    hdCount: 22,
    tag: "Most Popular",
    badgeColor: "#2563EB",
    language: "Hindi",
    highlights: ["All Top GECs in HD", "Bollywood Movie Channels", "3 Kids Channels", "National News"],
    includedChannelIds: [
      "ch-starplus-hd", "ch-colors-hd", "ch-sony-hd", "ch-zeetv-hd", "ch-sab-hd",
      "ch-stargold-hd", "ch-sonymax-hd", "ch-aajtak-hd", "ch-nick-sd", "ch-pogo-sd",
    ],
  },
  {
    code: "pack-sports-entertainment",
    name: "Sports & Cricket Mania HD",
    description: "Every live cricket, football & kabaddi action channel plus top GECs.",
    monthlyPrice: 239,
    channelCount: 74,
    hdCount: 28,
    tag: "Live Sports",
    badgeColor: "#10B981",
    language: "Hindi + English",
    highlights: ["Star Sports 1 & Hindi HD", "Sony Sports Ten 1 & 5 HD", "Top Entertainment HD", "Movie Hits"],
    includedChannelIds: [
      "ch-starsports1-hd", "ch-starsports1hi-hd", "ch-sonyten1-hd", "ch-sonyten5-hd",
      "ch-starplus-hd", "ch-sony-hd", "ch-stargold-hd", "ch-aajtak-hd",
    ],
  },
  {
    code: "pack-all-in-one-hd",
    name: "Mega All-in-One HD",
    description: "Complete household bundle with movies, sports, kids, infotainment & news.",
    monthlyPrice: 349,
    channelCount: 112,
    hdCount: 44,
    tag: "Best Value",
    badgeColor: "#7C3AED",
    language: "Multi-Language",
    highlights: ["Full Sports Bouquet", "Hollywood & Bollywood HD", "Nat Geo & Discovery HD", "Kids + Business News"],
    includedChannelIds: [
      "ch-starplus-hd", "ch-colors-hd", "ch-sony-hd", "ch-zeetv-hd", "ch-sab-hd",
      "ch-stargold-hd", "ch-sonymax-hd", "ch-zeecinema-hd", "ch-starmovies-hd",
      "ch-starsports1-hd", "ch-starsports1hi-hd", "ch-sonyten1-hd", "ch-cn-hd",
      "ch-natgeo-hd", "ch-discovery-hd", "ch-aajtak-hd",
    ],
  },
  {
    code: "pack-hindi-lite-sd",
    name: "Hindi Value Lite SD",
    description: "Budget-friendly essential pack covering daily serials, movies & news.",
    monthlyPrice: 99,
    channelCount: 46,
    hdCount: 0,
    tag: null,
    badgeColor: "#0EA5E9",
    language: "Hindi",
    highlights: ["Essential GEC Channels", "24x7 Hindi News", "Kids Favorites", "Free-to-Air Bouquet"],
    includedChannelIds: ["ch-nick-sd", "ch-pogo-sd", "ch-ndtv-sd"],
  },
  {
    code: "pack-south-super-hd",
    name: "South Super HD",
    description: "Curated Tamil & Telugu entertainment, movies, sports & infotainment in HD.",
    monthlyPrice: 219,
    channelCount: 64,
    hdCount: 24,
    tag: "Regional",
    badgeColor: "#EA580C",
    language: "Tamil + Telugu",
    highlights: ["Sun TV HD & Star Maa HD", "Live Sports HD", "Kids & News", "Discovery & Nat Geo"],
    includedChannelIds: [
      "ch-suntv-hd", "ch-startelugu-hd", "ch-starsports1-hd", "ch-natgeo-hd", "ch-cn-hd", "ch-ndtv-sd",
    ],
  },
  {
    code: "pack-marathi-family-hd",
    name: "Marathi + Hindi Family HD",
    description: "Complete regional Marathi favorites bundled with Hindi movies & news.",
    monthlyPrice: 189,
    channelCount: 62,
    hdCount: 19,
    tag: null,
    badgeColor: "#6D28D9",
    language: "Marathi + Hindi",
    highlights: ["Zee Marathi HD", "Hindi Blockbusters", "Kids Pack Included", "Live News"],
    includedChannelIds: [
      "ch-zeemarathi-hd", "ch-starplus-hd", "ch-stargold-hd", "ch-aajtak-hd", "ch-pogo-sd",
    ],
  },
];

/**
 * Static auto-seeding is disabled so DTH Hub serves dynamic database records only.
 * Existing database rows are preserved; add/manage packs & channels via Admin APIs or provider sync.
 */
export async function ensureDthCatalogSeeded(): Promise<void> {
  return;
}
