# Seed defects

The seed contains 24 real selling units. The following counts are deliberate changes to sourced records. Products can appear in multiple rows. All PIM actors, review timestamps, feedback and history are demo fixtures.

| Group | Products |
|---|---:|
| Clean (control) | 6 |
| Missing marketing copy | 4 |
| Too few images | 3 |
| Stale status/dates | 3 |
| Stale price | 2 |
| Wrong data | 3 |
| Compliance gaps | 3 |
| Missing logistics | 2 |
| Retailer feedback pending | 3 |

## How to read the fixtures

Each matching private truth row supplies field-level source URLs. A truth field absent from both records is outside the planted corrections. Reference notes identify unresolved measurements, regional differences, and safety details that require a person to check. The skill must use manufacturer evidence for safety. Product Status denotes the retailer’s catalog lifecycle. An active listing can be out of stock. Manufacturer-confirmed discontinued stock is marked Discontinued.

Measures are stored as a numeric Value and a UOM. Field IDs are deterministic UUIDv5 values, using the standard URL namespace and `https://demo.levelup.invalid/attribute/<exact attribute name>`. Asset fields contain IDs in the PIM and direct source URLs in truth. In the PIM the source URLs are on the corresponding Assets entries. Additional gallery, screenshot and contents roles describe the available views. Pending recipient comments are in feedback.json and sample edits in history.json.

## Product-by-product map

### WindBots: 6-in-1 Wind-Powered Machine Kit · 00814743016934

- **Missing marketing copy** — Long Description, Feature Bullet 1, Feature Bullet 2, Feature Bullet 3
- **Too few images** — Back Image, Assembled Model Image
- **Compliance gaps** — Choking Hazard Warning
- **Missing logistics** — Package Depth

### Remote-Control Robotics · 00810172680975

- **Compliance gaps** — Batteries Required, Batteries Included, Battery Type, Battery Quantity

### Air-Power Turbo Racer · 00814743019430

Clean control.

### Warpaints Fanatic: Starter Set · 05713799806603

- **Wrong data** — Brand

### The Legend of Zelda: Tears of the Kingdom Collector’s Edition – Nintendo Switch · 00045496598082

- **Too few images** — Contents Image, Screenshot 1 Image

### TUNIC Deluxe Edition – Nintendo Switch · 00850021028527

- **Missing marketing copy** — Long Description, Feature Bullet 1, Feature Bullet 2, Feature Bullet 3

### The Gang · 00814743018983

Clean control.

### Lost Cities: The Card Game with 6th Expedition · 00814743013896

Clean control.

### Ubongo 3D · 05060282511316

Clean control.

### My Island · 00814743018167

Clean control.

### Mario Kart 8 Deluxe · 00045496590475

- **Compliance gaps** — ESRB Rating

### Super Mario Odyssey · 00045496590741

- **Missing marketing copy** — Long Description, Feature Bullet 1, Feature Bullet 2, Feature Bullet 3

### Mario Kart World · 00045496905453

- **Stale status/dates** — Product Status

### Donkey Kong Bananza · 00045496905576

Clean control.

### Pokémon Pokopia · 00045496906047

- **Stale status/dates** — Product Status

### Minecraft · 00045496591779

- **Wrong data** — Platform

### Nintendo Switch 2 System · 00045496885816

- **Stale price** — MSRP (USD)

### Nintendo Switch Pro Controller · 00045496590161

- **Stale price** — MSRP (USD)

### Turtle Beach Airlite Fit Wired Gaming Headset for Nintendo Switch 2 – White & Black · 00840454402179

- **Wrong data** — Product Weight

### Game & Watch: Super Mario Bros. · 00045496883041

- **Stale status/dates** — Product Status

### Disney Lorcana TCG: Fabled Illumineer’s Trove · 04050368986139

- **Missing logistics** — Package Height, Package Width, Package Depth, Country of Origin

### Disney Lorcana TCG: Fabled Amber & Sapphire Ariel & Mulan Single-Player Deck · 04050368986030

- **Missing marketing copy** — Long Description, Feature Bullet 1, Feature Bullet 2, Feature Bullet 3
- **Retailer feedback pending** — Search Keywords, Include the deck’s two ink colors and lead characters in the search keywords.

### Disney Lorcana TCG: Reign of Jafar Booster Display Box · 04050368985583

- **Too few images** — Detail 1 Image, Detail 2 Image
- **Retailer feedback pending** — Feature Bullet 1, Bullet 1 exceeds the 250-character limit. Replace it with a short line stating the pack count.

### Disney Lorcana TCG: The First Chapter Elsa Card Sleeves · 04050368981776

- **Retailer feedback pending** — Feature Bullet 1, State how many individual sleeves are included in the first bullet.
