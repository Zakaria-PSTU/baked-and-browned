# Image replacement guide

## Local illustrative preview

```bash
cd backend  && ./mvnw spring-boot:test-run -Dspring-boot.run.arguments="--spring.profiles.active=dev"
cd frontend && npm run start:preview      # http://localhost:4200
```

`npm start` and `npm run build` show no illustrative content. Never deploy output built with the
`preview` configuration: its asset folder is copied into that output.

The preview works only in the browser and writes nothing to the database:

- Categories the API does not return are added so their tiles show. They are marked "Preview only"
  and are not links (tiles, menus, drawer, footer, menu-page chips; the desktop row shows "Preview"
  under the name). "All products" and "Menu" still
  open the real menu.
- Signature slugs the API answers with 404 get an illustrative card with ORDER disabled and the
  reason shown. A genuine product keeps its working ORDER link. Other API errors stay errors.
- Anything genuine wins: API categories, a product's own `imageUrl`, configured signature slugs,
  a published banner with its image, and entries in `layout/category-media.ts` (see Transition).

All 16 preview photographs (nine categories, six signature products, one editorial banner) are **AI-generated illustrative images** matching the approved F4 mock design. They are approved for local preview only, not verified photographs of saleable products.

## Files (`frontend/preview-media/`)

Replace a file by overwriting it under the same name (PNG). Restart `start:preview` if the browser
still shows the old one. No source change is needed. Pictures are cropped to fit, never stretched.

| File                                   | Used for                        | Now (px)  | Recommended (px)                      |
| -------------------------------------- | ------------------------------- | --------- | ------------------------------------- |
| `category-brownies.png`                | slug `brownies`                 | 1200x1200 | 1200x1200                             |
| `category-signature-cakes.png`         | `signature-cakes`               | 1200x1200 | 1200x1200                             |
| `category-bomboloni.png`               | `bomboloni`                     | 1200x1200 | 1200x1200                             |
| `category-cookies-and-treats.png`      | `cookies-and-treats`            | 1200x1200 | 1200x1200                             |
| `category-swiss-roll.png`              | `swiss-roll`                    | 1200x1200 | 1200x1200                             |
| `category-cheesecakes.png`             | `cheesecakes`                   | 1200x1200 | 1200x1200                             |
| `category-brioche-and-buns.png`        | `brioche-and-buns`              | 1200x1200 | 1200x1200                             |
| `category-artisan-breads.png`          | `artisan-breads`                | 1200x1200 | 1200x1200                             |
| `category-pound-cake.png`              | `pound-cake`                    | 1200x1200 | 1200x1200                             |
| `product-classic-fudge-brownie.png`    | product `classic-fudge-brownie` | 800x800   | 800x800                               |
| `product-signature-chocolate-cake.png` | `signature-chocolate-cake`      | 800x800   | 800x800                               |
| `product-chocolate-bomboloni.png`      | `chocolate-bomboloni`           | 800x800   | 800x800                               |
| `product-chocolate-chip-cookie.png`    | `chocolate-chip-cookie`         | 800x800   | 800x800                               |
| `product-chocolate-swiss-roll.png`     | `chocolate-swiss-roll`          | 800x800   | 800x800                               |
| `product-classic-cheesecake.png`       | `classic-cheesecake`            | 800x800   | 800x800                               |
| `editorial-banner.png`                 | editorial banner                | 1448x1086 | 1448x1086 (4:3, native; not upscaled) |

### Category photographs installed (F4-R2A)

Installed on 5 Dec 2026 from `brand-assets/F4-category-photography/`, unchanged copies. Originals are
1200x1200 and no upscaling was done; the brief stated 1254x1254, which these files do not match. Brioche
& Buns, Artisan Breads and Pound Cake are now mapped; Brioche & Buns has a home tile, the other two
appear in menus only. To replace one, overwrite the file. Adding a new category needs one line in
`PREVIEW_CATEGORY_IMAGES` in `src/preview/illustrative-media.ts`.

Checksums (SHA-256, first 16 hex digits): brownies `59cc4a6a172f1a3a`, signature-cakes
`82bea9c2911119dd`, bomboloni `64367e619e41a96e`, cookies-and-treats `83f4d9db741b034d`, swiss-roll
`883b17b3843a24fb`, cheesecakes `df8199c9ec705799`, brioche-and-buns `143866a6b26cc02d`,
artisan-breads `708780b8c4bf1695`, pound-cake `52669228be82a6ab`. Total 20,399,588 bytes (about 19.5 MB).

The preview build copies these into the local output. Use the 800px and banner rows above when those
images are supplied.

## How to replace

- **Category photograph:** overwrite `category-<slug>.png`. The home grid and the collections menu
  read the same mapping, so both change.
- **Product photograph (preview):** overwrite `product-<slug>.png`.
- **Product photograph (genuine):** set the product's `imageUrl` (HTTPS, at most 2048 characters)
  in the admin product form. It takes precedence over the illustration.
- **Editorial banner:** overwrite `editorial-banner.png`.
- **Hero video and poster:** replace `public/media/hero-desktop.mp4` and `hero-poster.webp` under
  the same names (they are used by every build, preview or not). Sizes are set in
  `src/app/layout/hero-content.ts`.

## Transition to genuine production imagery (after owner approval)

1. Category photographs: optimised copies in `public/media/categories/`, with entries in
   `CATEGORY_IMAGE_FILES` in `src/app/layout/category-media.ts`.
2. Banner: `banner.image` and `banner.published` in `src/app/features/home/home-content.ts`.
3. Signature products: real slugs in `signatureSlugs` (same file); pictures come from `imageUrl`.
4. When nothing illustrative is needed, remove `src/preview/`, `preview-media/`, the `preview`
   entries in `angular.json`, `start:preview`, and the two preview lines in `app.config.ts`.

## Future enhancement (separately scoped, not authorised)

Admin Media Management: upload, storage and assignment of category, banner and product images.
