// A small built-in gazetteer: about 130 large cities and 55 countries with their coordinates, so a city and country in a table can be given a place on the map without a service. It resolves a name that many places share
// (Paris is in France and in Texas, Springfield in Illinois and Massachusetts) by the country or state given, and otherwise by size. Coordinates are the city centre to about a kilometre; populations are rounded, in thousands.

import { haversine } from "./geometry";

export interface Place {
  name: string;
  /** ISO 3166-1 alpha-2 country code. */
  country: string;
  /** US state or Canadian province code where several places share a name; otherwise empty. */
  region: string;
  lat: number;
  lon: number;
  /** In thousands. */
  population: number;
  aliases: string[];
}

export interface Country {
  code: string;
  name: string;
  aliases: string[];
  lat: number;
  lon: number;
}

export const PLACES: readonly Place[] = [
  { name: "New York", country: "US", region: "NY", lat: 40.7128, lon: -74.0060, population: 8800, aliases: ["NYC", "New York City"] },
  { name: "Los Angeles", country: "US", region: "CA", lat: 34.0522, lon: -118.2437, population: 3900, aliases: ["LA"] },
  { name: "Chicago", country: "US", region: "IL", lat: 41.8781, lon: -87.6298, population: 2700, aliases: [] },
  { name: "Houston", country: "US", region: "TX", lat: 29.7604, lon: -95.3698, population: 2300, aliases: [] },
  { name: "Phoenix", country: "US", region: "AZ", lat: 33.4484, lon: -112.0740, population: 1600, aliases: [] },
  { name: "Philadelphia", country: "US", region: "PA", lat: 39.9526, lon: -75.1652, population: 1600, aliases: [] },
  { name: "San Antonio", country: "US", region: "TX", lat: 29.4241, lon: -98.4936, population: 1500, aliases: [] },
  { name: "San Diego", country: "US", region: "CA", lat: 32.7157, lon: -117.1611, population: 1400, aliases: [] },
  { name: "Dallas", country: "US", region: "TX", lat: 32.7767, lon: -96.7970, population: 1300, aliases: [] },
  { name: "San Jose", country: "US", region: "CA", lat: 37.3382, lon: -121.8863, population: 1000, aliases: [] },
  { name: "Austin", country: "US", region: "TX", lat: 30.2672, lon: -97.7431, population: 960, aliases: [] },
  { name: "Seattle", country: "US", region: "WA", lat: 47.6062, lon: -122.3321, population: 740, aliases: [] },
  { name: "Denver", country: "US", region: "CO", lat: 39.7392, lon: -104.9903, population: 710, aliases: [] },
  { name: "Boston", country: "US", region: "MA", lat: 42.3601, lon: -71.0589, population: 690, aliases: [] },
  { name: "Washington", country: "US", region: "DC", lat: 38.9072, lon: -77.0369, population: 690, aliases: ["Washington DC", "Washington D.C."] },
  { name: "San Francisco", country: "US", region: "CA", lat: 37.7749, lon: -122.4194, population: 870, aliases: ["SF"] },
  { name: "Miami", country: "US", region: "FL", lat: 25.7617, lon: -80.1918, population: 440, aliases: [] },
  { name: "Atlanta", country: "US", region: "GA", lat: 33.7490, lon: -84.3880, population: 500, aliases: [] },
  { name: "Portland", country: "US", region: "OR", lat: 45.5152, lon: -122.6784, population: 650, aliases: [] },
  { name: "Las Vegas", country: "US", region: "NV", lat: 36.1699, lon: -115.1398, population: 640, aliases: [] },
  { name: "Detroit", country: "US", region: "MI", lat: 42.3314, lon: -83.0458, population: 640, aliases: [] },
  { name: "Minneapolis", country: "US", region: "MN", lat: 44.9778, lon: -93.2650, population: 430, aliases: [] },
  { name: "Paris", country: "US", region: "TX", lat: 33.6609, lon: -95.5555, population: 25, aliases: [] },
  { name: "Springfield", country: "US", region: "IL", lat: 39.7817, lon: -89.6501, population: 114, aliases: [] },
  { name: "Springfield", country: "US", region: "MA", lat: 42.1015, lon: -72.5898, population: 155, aliases: [] },
  { name: "Portland", country: "US", region: "ME", lat: 43.6591, lon: -70.2568, population: 68, aliases: [] },
  { name: "Birmingham", country: "US", region: "AL", lat: 33.5186, lon: -86.8104, population: 200, aliases: [] },
  { name: "Cambridge", country: "US", region: "MA", lat: 42.3736, lon: -71.1097, population: 118, aliases: [] },
  { name: "Toronto", country: "CA", region: "ON", lat: 43.6532, lon: -79.3832, population: 2900, aliases: [] },
  { name: "Montreal", country: "CA", region: "QC", lat: 45.5017, lon: -73.5673, population: 1800, aliases: ["Montréal"] },
  { name: "Vancouver", country: "CA", region: "BC", lat: 49.2827, lon: -123.1207, population: 660, aliases: [] },
  { name: "Calgary", country: "CA", region: "AB", lat: 51.0447, lon: -114.0719, population: 1300, aliases: [] },
  { name: "Ottawa", country: "CA", region: "ON", lat: 45.4215, lon: -75.6972, population: 1000, aliases: [] },
  { name: "London", country: "CA", region: "ON", lat: 42.9849, lon: -81.2453, population: 400, aliases: [] },
  { name: "Mexico City", country: "MX", region: "", lat: 19.4326, lon: -99.1332, population: 9200, aliases: ["Ciudad de México"] },
  { name: "Guadalajara", country: "MX", region: "", lat: 20.6597, lon: -103.3496, population: 1500, aliases: [] },
  { name: "São Paulo", country: "BR", region: "", lat: -23.5505, lon: -46.6333, population: 12300, aliases: ["Sao Paulo"] },
  { name: "Rio de Janeiro", country: "BR", region: "", lat: -22.9068, lon: -43.1729, population: 6700, aliases: ["Rio"] },
  { name: "Brasília", country: "BR", region: "", lat: -15.7939, lon: -47.8828, population: 3000, aliases: ["Brasilia"] },
  { name: "Buenos Aires", country: "AR", region: "", lat: -34.6037, lon: -58.3816, population: 3100, aliases: [] },
  { name: "Santiago", country: "CL", region: "", lat: -33.4489, lon: -70.6693, population: 6200, aliases: [] },
  { name: "Bogotá", country: "CO", region: "", lat: 4.7110, lon: -74.0721, population: 7400, aliases: ["Bogota"] },
  { name: "Lima", country: "PE", region: "", lat: -12.0464, lon: -77.0428, population: 9700, aliases: [] },
  { name: "London", country: "GB", region: "", lat: 51.5074, lon: -0.1278, population: 8980, aliases: [] },
  { name: "Manchester", country: "GB", region: "", lat: 53.4808, lon: -2.2426, population: 550, aliases: [] },
  { name: "Birmingham", country: "GB", region: "", lat: 52.4862, lon: -1.8904, population: 1100, aliases: [] },
  { name: "Edinburgh", country: "GB", region: "", lat: 55.9533, lon: -3.1883, population: 520, aliases: [] },
  { name: "Glasgow", country: "GB", region: "", lat: 55.8642, lon: -4.2518, population: 630, aliases: [] },
  { name: "Cambridge", country: "GB", region: "", lat: 52.2053, lon: 0.1218, population: 125, aliases: [] },
  { name: "Paris", country: "FR", region: "", lat: 48.8566, lon: 2.3522, population: 2100, aliases: [] },
  { name: "Lyon", country: "FR", region: "", lat: 45.7640, lon: 4.8357, population: 520, aliases: [] },
  { name: "Marseille", country: "FR", region: "", lat: 43.2965, lon: 5.3698, population: 870, aliases: [] },
  { name: "Toulouse", country: "FR", region: "", lat: 43.6047, lon: 1.4442, population: 480, aliases: [] },
  { name: "Nice", country: "FR", region: "", lat: 43.7102, lon: 7.2620, population: 340, aliases: [] },
  { name: "Berlin", country: "DE", region: "", lat: 52.5200, lon: 13.4050, population: 3700, aliases: [] },
  { name: "Hamburg", country: "DE", region: "", lat: 53.5511, lon: 9.9937, population: 1850, aliases: [] },
  { name: "Munich", country: "DE", region: "", lat: 48.1351, lon: 11.5820, population: 1500, aliases: ["München"] },
  { name: "Frankfurt", country: "DE", region: "", lat: 50.1109, lon: 8.6821, population: 750, aliases: ["Frankfurt am Main"] },
  { name: "Cologne", country: "DE", region: "", lat: 50.9375, lon: 6.9603, population: 1080, aliases: ["Köln"] },
  { name: "Madrid", country: "ES", region: "", lat: 40.4168, lon: -3.7038, population: 3300, aliases: [] },
  { name: "Barcelona", country: "ES", region: "", lat: 41.3851, lon: 2.1734, population: 1600, aliases: [] },
  { name: "Valencia", country: "ES", region: "", lat: 39.4699, lon: -0.3763, population: 800, aliases: [] },
  { name: "Rome", country: "IT", region: "", lat: 41.9028, lon: 12.4964, population: 2800, aliases: ["Roma"] },
  { name: "Milan", country: "IT", region: "", lat: 45.4642, lon: 9.1900, population: 1400, aliases: ["Milano"] },
  { name: "Naples", country: "IT", region: "", lat: 40.8518, lon: 14.2681, population: 960, aliases: ["Napoli"] },
  { name: "Lisbon", country: "PT", region: "", lat: 38.7223, lon: -9.1393, population: 540, aliases: ["Lisboa"] },
  { name: "Amsterdam", country: "NL", region: "", lat: 52.3676, lon: 4.9041, population: 870, aliases: [] },
  { name: "Rotterdam", country: "NL", region: "", lat: 51.9244, lon: 4.4777, population: 650, aliases: [] },
  { name: "Brussels", country: "BE", region: "", lat: 50.8503, lon: 4.3517, population: 1200, aliases: ["Bruxelles"] },
  { name: "Zurich", country: "CH", region: "", lat: 47.3769, lon: 8.5417, population: 420, aliases: ["Zürich"] },
  { name: "Geneva", country: "CH", region: "", lat: 46.2044, lon: 6.1432, population: 200, aliases: ["Genève"] },
  { name: "Vienna", country: "AT", region: "", lat: 48.2082, lon: 16.3738, population: 1900, aliases: ["Wien"] },
  { name: "Stockholm", country: "SE", region: "", lat: 59.3293, lon: 18.0686, population: 980, aliases: [] },
  { name: "Oslo", country: "NO", region: "", lat: 59.9139, lon: 10.7522, population: 700, aliases: [] },
  { name: "Copenhagen", country: "DK", region: "", lat: 55.6761, lon: 12.5683, population: 640, aliases: ["København"] },
  { name: "Helsinki", country: "FI", region: "", lat: 60.1699, lon: 24.9384, population: 650, aliases: [] },
  { name: "Warsaw", country: "PL", region: "", lat: 52.2297, lon: 21.0122, population: 1800, aliases: ["Warszawa"] },
  { name: "Prague", country: "CZ", region: "", lat: 50.0755, lon: 14.4378, population: 1300, aliases: ["Praha"] },
  { name: "Budapest", country: "HU", region: "", lat: 47.4979, lon: 19.0402, population: 1750, aliases: [] },
  { name: "Athens", country: "GR", region: "", lat: 37.9838, lon: 23.7275, population: 660, aliases: [] },
  { name: "Dublin", country: "IE", region: "", lat: 53.3498, lon: -6.2603, population: 550, aliases: [] },
  { name: "Moscow", country: "RU", region: "", lat: 55.7558, lon: 37.6173, population: 12600, aliases: ["Москва"] },
  { name: "Saint Petersburg", country: "RU", region: "", lat: 59.9311, lon: 30.3609, population: 5400, aliases: ["St Petersburg"] },
  { name: "Istanbul", country: "TR", region: "", lat: 41.0082, lon: 28.9784, population: 15500, aliases: [] },
  { name: "Ankara", country: "TR", region: "", lat: 39.9334, lon: 32.8597, population: 5500, aliases: [] },
  { name: "Kyiv", country: "UA", region: "", lat: 50.4501, lon: 30.5234, population: 2900, aliases: ["Kiev"] },
  { name: "Dubai", country: "AE", region: "", lat: 25.2048, lon: 55.2708, population: 3400, aliases: [] },
  { name: "Riyadh", country: "SA", region: "", lat: 24.7136, lon: 46.6753, population: 7000, aliases: [] },
  { name: "Tel Aviv", country: "IL", region: "", lat: 32.0853, lon: 34.7818, population: 460, aliases: [] },
  { name: "Cairo", country: "EG", region: "", lat: 30.0444, lon: 31.2357, population: 9500, aliases: [] },
  { name: "Lagos", country: "NG", region: "", lat: 6.5244, lon: 3.3792, population: 14800, aliases: [] },
  { name: "Nairobi", country: "KE", region: "", lat: -1.2921, lon: 36.8219, population: 4400, aliases: [] },
  { name: "Johannesburg", country: "ZA", region: "", lat: -26.2041, lon: 28.0473, population: 5600, aliases: [] },
  { name: "Cape Town", country: "ZA", region: "", lat: -33.9249, lon: 18.4241, population: 4600, aliases: [] },
  { name: "Casablanca", country: "MA", region: "", lat: 33.5731, lon: -7.5898, population: 3400, aliases: [] },
  { name: "Addis Ababa", country: "ET", region: "", lat: 9.0300, lon: 38.7400, population: 3400, aliases: [] },
  { name: "Tokyo", country: "JP", region: "", lat: 35.6762, lon: 139.6503, population: 13900, aliases: ["東京"] },
  { name: "Osaka", country: "JP", region: "", lat: 34.6937, lon: 135.5023, population: 2700, aliases: [] },
  { name: "Seoul", country: "KR", region: "", lat: 37.5665, lon: 126.9780, population: 9700, aliases: [] },
  { name: "Beijing", country: "CN", region: "", lat: 39.9042, lon: 116.4074, population: 21500, aliases: ["北京", "Peking"] },
  { name: "Shanghai", country: "CN", region: "", lat: 31.2304, lon: 121.4737, population: 24900, aliases: ["上海"] },
  { name: "Shenzhen", country: "CN", region: "", lat: 22.5431, lon: 114.0579, population: 12500, aliases: [] },
  { name: "Guangzhou", country: "CN", region: "", lat: 23.1291, lon: 113.2644, population: 15300, aliases: ["Canton"] },
  { name: "Hong Kong", country: "HK", region: "", lat: 22.3193, lon: 114.1694, population: 7500, aliases: [] },
  { name: "Taipei", country: "TW", region: "", lat: 25.0330, lon: 121.5654, population: 2600, aliases: [] },
  { name: "Singapore", country: "SG", region: "", lat: 1.3521, lon: 103.8198, population: 5700, aliases: [] },
  { name: "Bangkok", country: "TH", region: "", lat: 13.7563, lon: 100.5018, population: 10500, aliases: [] },
  { name: "Jakarta", country: "ID", region: "", lat: -6.2088, lon: 106.8456, population: 10600, aliases: [] },
  { name: "Manila", country: "PH", region: "", lat: 14.5995, lon: 120.9842, population: 1800, aliases: [] },
  { name: "Kuala Lumpur", country: "MY", region: "", lat: 3.1390, lon: 101.6869, population: 1800, aliases: [] },
  { name: "Hanoi", country: "VN", region: "", lat: 21.0285, lon: 105.8542, population: 8000, aliases: [] },
  { name: "Ho Chi Minh City", country: "VN", region: "", lat: 10.8231, lon: 106.6297, population: 9000, aliases: ["Saigon"] },
  { name: "Mumbai", country: "IN", region: "", lat: 19.0760, lon: 72.8777, population: 12400, aliases: ["Bombay"] },
  { name: "Delhi", country: "IN", region: "", lat: 28.7041, lon: 77.1025, population: 16800, aliases: ["New Delhi"] },
  { name: "Bangalore", country: "IN", region: "", lat: 12.9716, lon: 77.5946, population: 8400, aliases: ["Bengaluru"] },
  { name: "Kolkata", country: "IN", region: "", lat: 22.5726, lon: 88.3639, population: 4500, aliases: ["Calcutta"] },
  { name: "Chennai", country: "IN", region: "", lat: 13.0827, lon: 80.2707, population: 7100, aliases: ["Madras"] },
  { name: "Karachi", country: "PK", region: "", lat: 24.8607, lon: 67.0011, population: 14900, aliases: [] },
  { name: "Lahore", country: "PK", region: "", lat: 31.5497, lon: 74.3436, population: 11100, aliases: [] },
  { name: "Dhaka", country: "BD", region: "", lat: 23.8103, lon: 90.4125, population: 8900, aliases: [] },
  { name: "Tehran", country: "IR", region: "", lat: 35.6892, lon: 51.3890, population: 8700, aliases: [] },
  { name: "Baghdad", country: "IQ", region: "", lat: 33.3152, lon: 44.3661, population: 7200, aliases: [] },
  { name: "Sydney", country: "AU", region: "", lat: -33.8688, lon: 151.2093, population: 5300, aliases: [] },
  { name: "Melbourne", country: "AU", region: "", lat: -37.8136, lon: 144.9631, population: 5000, aliases: [] },
  { name: "Brisbane", country: "AU", region: "", lat: -27.4698, lon: 153.0251, population: 2500, aliases: [] },
  { name: "Perth", country: "AU", region: "", lat: -31.9505, lon: 115.8605, population: 2100, aliases: [] },
  { name: "Auckland", country: "NZ", region: "", lat: -36.8485, lon: 174.7633, population: 1650, aliases: [] },
  { name: "Wellington", country: "NZ", region: "", lat: -41.2866, lon: 174.7756, population: 215, aliases: [] },
];

export const COUNTRIES: readonly Country[] = [
  { code: "US", name: "United States", aliases: ["USA", "United States of America", "US", "U.S.", "America"], lat: 39.8283, lon: -98.5795 },
  { code: "CA", name: "Canada", aliases: ["CAN"], lat: 56.1304, lon: -106.3468 },
  { code: "MX", name: "Mexico", aliases: ["MEX"], lat: 23.6345, lon: -102.5528 },
  { code: "BR", name: "Brazil", aliases: ["BRA", "Brasil"], lat: -14.2350, lon: -51.9253 },
  { code: "AR", name: "Argentina", aliases: ["ARG"], lat: -38.4161, lon: -63.6167 },
  { code: "CL", name: "Chile", aliases: ["CHL"], lat: -35.6751, lon: -71.5430 },
  { code: "CO", name: "Colombia", aliases: ["COL"], lat: 4.5709, lon: -74.2973 },
  { code: "PE", name: "Peru", aliases: ["PER"], lat: -9.1900, lon: -75.0152 },
  { code: "GB", name: "United Kingdom", aliases: ["UK", "GBR", "Great Britain", "England"], lat: 55.3781, lon: -3.4360 },
  { code: "FR", name: "France", aliases: ["FRA"], lat: 46.2276, lon: 2.2137 },
  { code: "DE", name: "Germany", aliases: ["DEU", "Deutschland"], lat: 51.1657, lon: 10.4515 },
  { code: "ES", name: "Spain", aliases: ["ESP", "España"], lat: 40.4637, lon: -3.7492 },
  { code: "IT", name: "Italy", aliases: ["ITA", "Italia"], lat: 41.8719, lon: 12.5674 },
  { code: "PT", name: "Portugal", aliases: ["PRT"], lat: 39.3999, lon: -8.2245 },
  { code: "NL", name: "Netherlands", aliases: ["NLD", "Holland"], lat: 52.1326, lon: 5.2913 },
  { code: "BE", name: "Belgium", aliases: ["BEL"], lat: 50.5039, lon: 4.4699 },
  { code: "CH", name: "Switzerland", aliases: ["CHE"], lat: 46.8182, lon: 8.2275 },
  { code: "AT", name: "Austria", aliases: ["AUT"], lat: 47.5162, lon: 14.5501 },
  { code: "SE", name: "Sweden", aliases: ["SWE"], lat: 60.1282, lon: 18.6435 },
  { code: "NO", name: "Norway", aliases: ["NOR"], lat: 60.4720, lon: 8.4689 },
  { code: "DK", name: "Denmark", aliases: ["DNK"], lat: 56.2639, lon: 9.5018 },
  { code: "FI", name: "Finland", aliases: ["FIN"], lat: 61.9241, lon: 25.7482 },
  { code: "PL", name: "Poland", aliases: ["POL"], lat: 51.9194, lon: 19.1451 },
  { code: "CZ", name: "Czechia", aliases: ["CZE", "Czech Republic"], lat: 49.8175, lon: 15.4730 },
  { code: "HU", name: "Hungary", aliases: ["HUN"], lat: 47.1625, lon: 19.5033 },
  { code: "GR", name: "Greece", aliases: ["GRC"], lat: 39.0742, lon: 21.8243 },
  { code: "IE", name: "Ireland", aliases: ["IRL"], lat: 53.4129, lon: -8.2439 },
  { code: "RU", name: "Russia", aliases: ["RUS", "Russian Federation"], lat: 61.5240, lon: 105.3188 },
  { code: "TR", name: "Turkey", aliases: ["TUR", "Türkiye"], lat: 38.9637, lon: 35.2433 },
  { code: "UA", name: "Ukraine", aliases: ["UKR"], lat: 48.3794, lon: 31.1656 },
  { code: "AE", name: "United Arab Emirates", aliases: ["UAE"], lat: 23.4241, lon: 53.8478 },
  { code: "SA", name: "Saudi Arabia", aliases: ["SAU"], lat: 23.8859, lon: 45.0792 },
  { code: "IL", name: "Israel", aliases: ["ISR"], lat: 31.0461, lon: 34.8516 },
  { code: "EG", name: "Egypt", aliases: ["EGY"], lat: 26.8206, lon: 30.8025 },
  { code: "NG", name: "Nigeria", aliases: ["NGA"], lat: 9.0820, lon: 8.6753 },
  { code: "KE", name: "Kenya", aliases: ["KEN"], lat: -0.0236, lon: 37.9062 },
  { code: "ZA", name: "South Africa", aliases: ["ZAF"], lat: -30.5595, lon: 22.9375 },
  { code: "MA", name: "Morocco", aliases: ["MAR"], lat: 31.7917, lon: -7.0926 },
  { code: "ET", name: "Ethiopia", aliases: ["ETH"], lat: 9.1450, lon: 40.4897 },
  { code: "JP", name: "Japan", aliases: ["JPN"], lat: 36.2048, lon: 138.2529 },
  { code: "KR", name: "South Korea", aliases: ["KOR", "Korea"], lat: 35.9078, lon: 127.7669 },
  { code: "CN", name: "China", aliases: ["CHN", "PRC"], lat: 35.8617, lon: 104.1954 },
  { code: "HK", name: "Hong Kong", aliases: ["HKG"], lat: 22.3193, lon: 114.1694 },
  { code: "TW", name: "Taiwan", aliases: ["TWN"], lat: 23.6978, lon: 120.9605 },
  { code: "SG", name: "Singapore", aliases: ["SGP"], lat: 1.3521, lon: 103.8198 },
  { code: "TH", name: "Thailand", aliases: ["THA"], lat: 15.8700, lon: 100.9925 },
  { code: "ID", name: "Indonesia", aliases: ["IDN"], lat: -0.7893, lon: 113.9213 },
  { code: "PH", name: "Philippines", aliases: ["PHL"], lat: 12.8797, lon: 121.7740 },
  { code: "MY", name: "Malaysia", aliases: ["MYS"], lat: 4.2105, lon: 101.9758 },
  { code: "VN", name: "Vietnam", aliases: ["VNM", "Viet Nam"], lat: 14.0583, lon: 108.2772 },
  { code: "IN", name: "India", aliases: ["IND"], lat: 20.5937, lon: 78.9629 },
  { code: "PK", name: "Pakistan", aliases: ["PAK"], lat: 30.3753, lon: 69.3451 },
  { code: "BD", name: "Bangladesh", aliases: ["BGD"], lat: 23.6850, lon: 90.3563 },
  { code: "IR", name: "Iran", aliases: ["IRN"], lat: 32.4279, lon: 53.6880 },
  { code: "IQ", name: "Iraq", aliases: ["IRQ"], lat: 33.2232, lon: 43.6793 },
  { code: "AU", name: "Australia", aliases: ["AUS"], lat: -25.2744, lon: 133.7751 },
  { code: "NZ", name: "New Zealand", aliases: ["NZL"], lat: -40.9006, lon: 174.8860 },
];


export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();

const countryByKey = new Map<string, Country>();
for (const c of COUNTRIES) for (const key of [c.code, c.name, ...c.aliases]) countryByKey.set(fold(key), c);

/** The country a name, code or alias stands for ("USA", "United States", "us", "Deutschland"). */
export function findCountry(name: string): Country | null {
  return countryByKey.get(fold(name)) ?? null;
}

export interface GeocodeQuery {
  city?: string;
  /** A country name or code. */
  country?: string;
  /** A US state or Canadian province code or name where the city's name is shared. */
  region?: string;
}

export interface GeocodeResult {
  lat: number;
  lon: number;
  /** What was matched: "city" for a place, "country" when only a country was given, "ambiguous" when several places share the name and nothing separated them (the largest was taken). */
  level: "city" | "country" | "ambiguous";
  place: string;
  country: string;
  /** How many places carried the name before the country and region were applied. */
  candidates: number;
}

const placeKeys = new Map<string, Place[]>();
for (const p of PLACES) for (const key of [p.name, ...p.aliases]) placeKeys.set(fold(key), [...(placeKeys.get(fold(key)) ?? []), p]);

const STATE_NAMES: Record<string, string> = { texas: "TX", illinois: "IL", massachusetts: "MA", maine: "ME", alabama: "AL", california: "CA", "new york": "NY", ontario: "ON", washington: "WA", oregon: "OR", colorado: "CO", florida: "FL", georgia: "GA" };

/** Gives a city (and country, and state) its coordinates; null when the gazetteer does not know it. A name that is only a country gives the country's centre. */
export function geocode(query: GeocodeQuery): GeocodeResult | null {
  const country = query.country ? findCountry(query.country) : null;
  if (query.city && query.city.trim() !== "") {
    let candidates = placeKeys.get(fold(query.city)) ?? [];
    const total = candidates.length;
    if (candidates.length === 0) return null;
    if (country) candidates = candidates.filter((p) => p.country === country.code);
    else if (query.country && query.country.trim() !== "") return null;
    if (query.region && query.region.trim() !== "") {
      const wanted = STATE_NAMES[fold(query.region)] ?? query.region.trim().toUpperCase();
      candidates = candidates.filter((p) => p.region === wanted);
    }
    if (candidates.length === 0) return null;
    const best = [...candidates].sort((a, b) => b.population - a.population)[0];
    return { lat: best.lat, lon: best.lon, level: candidates.length > 1 || (total > 1 && !country && !query.region) ? "ambiguous" : "city", place: best.name, country: best.country, candidates: total };
  }
  if (country) return { lat: country.lat, lon: country.lon, level: "country", place: country.name, country: country.code, candidates: 1 };
  return null;
}

/** The nearest known place to a point, if one is within `maxKm` (the reverse of geocoding). */
export function reverseGeocode(lon: number, lat: number, maxKm = 50): { place: Place; distanceKm: number } | null {
  let best: { place: Place; distanceKm: number } | null = null;
  for (const p of PLACES) {
    const d = haversine(lon, lat, p.lon, p.lat) / 1000;
    if (!best || d < best.distanceKm) best = { place: p, distanceKm: d };
  }
  return best && best.distanceKm <= maxKm ? best : null;
}
