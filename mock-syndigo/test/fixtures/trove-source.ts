import type { SourceReader } from "../../src/catalog-source-reader.js";
export const maziplyTrove = "https://www.maziply.com/products/disney-lorcana-tcg-fabled-illumineers-trove.js";
export const troveMerchantImage = "https://cdn.shopify.com/s/files/1/0863/0758/files/disney-lorcana-tcg-fabled-illumineers-trove-package-front.webp?v=1757512924";
const publisherImage = "https://ravensburger.cloud/images/produktseiten/1200x1200/11098613.webp";
export const troveItem = { handle: "disney-lorcana-tcg-fabled-illumineers-trove", vendor: "Ravensburger",
  description: "<ul><li>UPC: 4050368986139</li><li>Item Number (MPN): 11098613</li><li>Packaging Size: 4 x 6.25 x 6.25 (H x W x L) Inches</li></ul>",
  variants: [{ sku: "RAVENSBURGER11098613", barcode: "4050368986139", requires_shipping: true }],
  media: [{ media_type: "image", alt: "Front of Disney Lorcana Fabled Illumineer’s Trove package featuring Mickey Mouse in fantasy costume on carousel artwork, with bold logo and Ravensburger branding.", src: troveMerchantImage }] };
export const readTroveFixture: SourceReader = async url => {
  if (url === maziplyTrove) return { body: JSON.stringify(troveItem), mediaType: "text/javascript" };
  if (url === publisherImage) return { body: "", mediaType: "image/webp", sha256: "51a30567ce0596ee97a9fdd266ac19424650b585bdac18e1b32449486c6e7a3c" };
  if (url === troveMerchantImage) return { body: "", mediaType: "image/jpeg", sha256: "412230bdc4d9b176cea173b42a8eb1d9f72b9a10d696c47c4dfc9d5cce27d377" };
  throw Error("Unexpected test source");
};
