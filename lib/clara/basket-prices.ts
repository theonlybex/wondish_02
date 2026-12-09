// Rough prices for the weekly basket's estimate (lib/clara/basket.ts).
//
// These are NOT a store's prices. They are typical United States supermarket
// prices for the usual pack of each catalog food, written by hand so the basket
// can say "about $58" and compare it with a budget. The app labels the figure
// an estimate. Placeholder for owner review; a store partner would replace it.
//
// `usd` buys `size` of `unit`. `loose` foods are sold by weight (meat, fish),
// so the cost follows the amount in quarter packs; everything else is bought in
// whole packs.
import type { BaseUnit } from "@/lib/grocery-quantities";

export interface Price { usd: number; size: number; unit: BaseUnit; loose?: true }

const lb = (usd: number): Price => ({ usd, size: 454, unit: "g", loose: true });
const g = (usd: number, size: number): Price => ({ usd, size, unit: "g" });
const ml = (usd: number, size: number): Price => ({ usd, size, unit: "mL" });
const each = (usd: number, size = 1): Price => ({ usd, size, unit: "count" });

export const PRICES: Readonly<Record<string, Price>> = {
  // Proteins
  "Boneless chicken breasts": lb(4.2), "Chicken thighs": lb(3), "Turkey breast": lb(5.5), "Ground turkey": lb(5), "Ground chicken": lb(5),
  "Ground beef": lb(5.5), "Sirloin steak": lb(10), "Ribeye steak": lb(15), "Pork chops": lb(4.5), "Bacon": g(6.5, 340),
  "Salmon fillets": lb(11), "Tilapia fillets": lb(6.5), "Catfish fillets": lb(7.5), "Canned tuna": g(1.5, 142), "Shrimp": lb(9), "Extra-firm tofu": g(2.5, 396),
  // Vegetables and fruit
  "Bell peppers": each(1.3), "Broccoli": g(2.5, 350), "Cauliflower": each(3.5), "Carrots": g(1.5, 454), "Celery": each(2), "Zucchini": each(1), "Cucumbers": each(0.9),
  "Mushrooms": g(2.8, 227), "Spinach": g(3, 142), "Kale": g(2.5, 200), "Arugula": g(3.5, 142), "Romaine lettuce": each(2.5), "Green cabbage": each(2.5), "Napa cabbage": each(3.5),
  "Green beans": g(2.8, 340), "Green peas": g(2, 340), "Asparagus": g(4, 454), "Brussels sprouts": g(4, 454), "Fennel": each(3), "Corn": each(0.8), "Avocados": each(1.3),
  "Roma tomatoes": each(0.4), "Cherry tomatoes": g(3.5, 283), "Russet potatoes": each(0.9), "Yukon Gold potatoes": each(0.8), "Sweet potatoes": each(1.2),
  "Lemons": each(0.7), "Limes": each(0.4), "Apples": each(0.9), "Bananas": each(0.3), "Oranges": each(0.9), "Peaches": each(0.9), "Blueberries": g(4, 170), "Strawberries": g(4, 454),
  // Grains, carbs and bread
  "Jasmine rice": g(3.5, 907), "Basmati rice": g(4.5, 907), "Brown rice": g(3, 907), "Wild rice": g(6, 227), "Arborio rice": g(5, 454), "Spaghetti": g(1.6, 454), "Penne": g(1.6, 454),
  "Quinoa": g(5, 340), "Couscous": g(3, 283), "Barley": g(2.5, 454), "Cornmeal": g(3, 680), "Rolled oats": g(4, 510), "Flour tortillas": each(3, 10), "Corn tortillas": each(2.5, 30), "Sliced bread": each(3, 20),
  // Nuts, seeds and dried fruit
  "Walnuts": g(6, 227), "Almonds": g(6, 227), "Sesame seeds": g(3.5, 100), "Chia seeds": g(5, 340), "Ground flaxseed": g(4.5, 454), "Raisins": g(3.5, 340),
  // Dairy and refrigerated
  "Unsalted butter": g(4.5, 454), "Large eggs": each(3.5, 12), "Whole milk": ml(4, 3785), "Almond milk": ml(3.5, 1890), "Oat milk": ml(4.5, 1890), "Heavy cream": ml(3.5, 473),
  "Shredded cheddar": g(3.5, 227), "Shredded mozzarella": g(3.5, 227), "Grated parmesan": g(4.5, 142), "Feta cheese": g(4.5, 170), "Plain Greek yogurt": g(5.5, 907), "Sour cream": g(2.5, 454),
  // Aromatics and herbs (garlic is counted in cloves, green onions in stalks)
  "Yellow onions": each(1), "Red onions": each(1.2), "White onions": each(1.2), "Shallots": each(0.8), "Garlic": each(0.7, 10), "Fresh ginger": g(1.5, 113), "Green onions": each(1.2, 6),
  "Fresh cilantro": each(1.2), "Fresh parsley": each(1.5), "Fresh basil": each(3), "Fresh rosemary": each(2.5), "Fresh thyme": each(2.5), "Fresh dill": each(2.5), "Jalapeño peppers": each(0.3),
  // Canned goods and broths
  "Black beans": g(1.2, 425), "Garbanzo beans": g(1.3, 425), "White beans": g(1.3, 425), "Green lentils": g(2.5, 454), "Red lentils": g(3, 454), "Diced tomatoes": g(1.3, 411), "Crushed tomatoes": g(2, 794),
  "Tomato paste": g(1.2, 170), "Coconut milk": ml(2.5, 400), "Chicken broth": ml(2.5, 946), "Vegetable broth": ml(2.5, 946), "Beef broth": ml(2.5, 946), "Chipotle peppers in adobo": g(2.5, 198),
  // Oils, vinegars and baking
  "Extra virgin olive oil": ml(9, 500), "Avocado oil": ml(10, 500), "Canola oil": ml(4.5, 1420), "Toasted sesame oil": ml(5, 150), "Rice vinegar": ml(3.5, 355), "Apple cider vinegar": ml(3.5, 473),
  "Balsamic vinegar": ml(5, 250), "Red wine vinegar": ml(3.5, 355), "All-purpose flour": g(3.5, 2268), "Cornstarch": g(2, 454), "Granulated sugar": g(3.5, 1814), "Brown sugar": g(3, 907),
  "Baking powder": g(2.5, 230), "Baking soda": g(1.2, 454),
  // Sauces and condiments
  "Soy sauce": ml(3.5, 296), "Sriracha": ml(4.5, 482), "Thai curry paste": g(3.5, 113), "Salsa roja": g(3.5, 454), "Salsa verde": g(3.5, 454), "Mayonnaise": ml(5, 887), "Dijon mustard": g(3.5, 340),
  "Ketchup": g(3.5, 567), "Honey": g(5.5, 340), "Maple syrup": ml(8, 236), "Pesto": g(4.5, 190), "Olives": g(3.5, 170),
  // Spices and seasonings: a jar each
  "Kosher salt": g(3.5, 1360), "Black peppercorns": g(4.5, 60), "Garlic powder": g(3, 90), "Onion powder": g(3, 75), "Ground cumin": g(3, 45), "Chili powder": g(3, 70), "Curry powder": g(3.5, 50),
  "Smoked paprika": g(3.5, 50), "Dried oregano": g(3, 20), "Dried thyme": g(3, 20), "Ground cinnamon": g(3, 65), "Nutmeg": g(4.5, 30), "Crushed red pepper flakes": g(3, 40), "Bay leaves": g(3.5, 5),
  "Vanilla extract": ml(8, 59), "Cocoa powder": g(4.5, 227),
};

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * About what a food costs. With an amount in the unit it is sold in, the cost follows the amount:
 * whole packs, or quarter packs (never under a half) for food sold by weight. Otherwise one pack.
 * null for a food the table does not know.
 */
export function estimatePrice(name: string, base?: number, baseUnit?: BaseUnit): number | null {
  const p = PRICES[name];
  if (!p) return null;
  if (base === undefined || !(base > 0) || baseUnit !== p.unit) return p.usd;
  const packs = p.loose ? Math.max(0.5, Math.ceil((base / p.size) * 4 - 1e-9) / 4) : Math.max(1, Math.ceil(base / p.size - 1e-9));
  return cents(p.usd * packs);
}
