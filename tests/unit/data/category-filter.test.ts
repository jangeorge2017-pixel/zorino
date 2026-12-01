import { describe, expect, it } from "vitest";
import {
  filterProductsForCategory,
  productMatchesCategoryListing,
} from "@/lib/data/category-keywords";

const image = "https://cdn.example.com/product.jpg";

describe("category listing filter", () => {
  it("keeps genuine phones and drops accessories or broken images", () => {
    const products = [
      { name: "Apple iPhone 15 Pro 256GB", category: "Cell Phones", imageSrc: image },
      { name: "Samsung Galaxy S24 Ultra", category: "Smartphones", imageSrc: image },
      { name: "Silicone Case for iPhone 15", category: "Cell Phones & Accessories", imageSrc: image },
      { name: "Camera Lens Kit for iPhone 15", category: "Cell Phones", imageSrc: image },
      { name: "Tempered Glass Screen Protector", category: "Cell Phones", imageSrc: image },
      { name: "Fast Charger and Cable", category: "Cell Phones", imageSrc: image },
      { name: "iPhone 15 Pro", category: "Cell Phones", imageSrc: "/broken-image.png" },
      { name: "Bluetooth Speaker", category: "Audio", imageSrc: image },
    ];

    const filtered = filterProductsForCategory(products, "phones");
    expect(filtered.map((product) => product.name)).toEqual([
      "Apple iPhone 15 Pro 256GB",
      "Samsung Galaxy S24 Ultra",
    ]);
  });

  it("keeps real TVs, laptops and consoles without stands, sleeves or controllers", () => {
    expect(
      productMatchesCategoryListing(
        { title: "Samsung 55 inch 4K Smart TV", category: "Televisions", imageUrl: image },
        "tvs",
      ),
    ).toBe(true);
    expect(
      productMatchesCategoryListing(
        { title: "TV Stand with Mount", category: "Televisions", imageUrl: image },
        "tvs",
      ),
    ).toBe(false);

    expect(
      productMatchesCategoryListing(
        { title: "Apple MacBook Air M3 13 inch", category: "Laptops", image_url: image },
        "laptops",
      ),
    ).toBe(true);
    expect(
      productMatchesCategoryListing(
        { title: "Laptop Sleeve Bag", category: "Laptops", image_url: image },
        "laptops",
      ),
    ).toBe(false);

    expect(
      productMatchesCategoryListing(
        { title: "Sony PlayStation 5 Slim Console", category: "Game Consoles", imageSrc: image },
        "gaming",
      ),
    ).toBe(true);
    expect(
      productMatchesCategoryListing(
        { title: "Wireless Game Controller for PS5", category: "Game Consoles", imageSrc: image },
        "gaming",
      ),
    ).toBe(false);
  });

  it("still accepts genuine non-device category products with usable images", () => {
    expect(
      productMatchesCategoryListing(
        { title: "Sony WH-1000XM5 Wireless Headphones", category: "Audio", imageSrc: image },
        "audio",
      ),
    ).toBe(true);
  });
});
