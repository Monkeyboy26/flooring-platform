// Hand-authored OC installation-cost guides — big-ticket intent (whole-house, LVP, umbrella).
//
// Companion to insert-cost-guides.mjs: these target the installation-service queries AI
// assistants (ChatGPT/Claude/Perplexity) answer with citations — the existing cost guides
// are already being fetched live by ChatGPT-User, so this extends the set toward the
// highest-ticket intents (whole-home replacement, LVP conversions, "what does flooring
// installation cost" umbrella). Ranges are typical OC market figures (framed as estimates,
// not our prices) and are kept CONSISTENT with the tile/hardwood guides so no two pages
// contradict each other when a model cross-checks.
//
//   node scripts/seo/insert-install-cost-guides.mjs [--dry-run]
//
// IDEMPOTENT: upserts on (type,slug). content_status='reviewed' so the AI generator never
// overwrites this hand-authored copy. Safe to re-run.

import { pool } from '../../db.js';

const DRY = process.argv.includes('--dry-run');

const GUIDES = [
  {
    slug: 'flooring-installation-cost-orange-county',
    title: 'Flooring Installation Cost in Orange County (2027)',
    h1: 'How Much Does Flooring Installation Cost in Orange County?',
    meta_title: 'Flooring Installation Cost in Orange County (2027) | Roma Flooring Designs',
    meta_description: 'What flooring installation costs in Orange County in 2027 — installed price per square foot for LVP, laminate, hardwood, tile, stone, and carpet, labor vs. material, and real project examples. Free local estimates.',
    intro_html: `<p><strong>In Orange County, professionally installed flooring typically runs $5–$25 per square foot in 2027</strong>, materials and labor combined, depending on what you put down: luxury vinyl plank is usually <strong>$5–$12/sq ft</strong> installed, laminate $4.50–$10, engineered hardwood $9–$18, solid hardwood $12–$25, porcelain tile $10–$25, and carpet $4–$9. A 1,000-square-foot main floor can therefore land anywhere from about <strong>$5,000 in vinyl plank to $20,000+ in tile or solid hardwood</strong>.</p>
<p>Those are typical local ranges, not quotes — the real number depends on the material, your subfloor, and what has to come out first. Below is how each material prices in the Orange County market, what's labor versus material, and what moves a bid up or down. For an exact figure, <a href="/installation">request a free in-home estimate</a> — we measure, check the subfloor, and price the whole job upfront.</p>`,
    content_html: `
<h2>Installed cost per square foot, by flooring type</h2>
<table>
  <caption>Typical installed cost per square foot — Orange County, 2027</caption>
  <thead><tr><th>Flooring</th><th>Material</th><th>Labor</th><th>Installed (all-in)</th></tr></thead>
  <tbody>
    <tr><td>Luxury vinyl plank (LVP)</td><td>$2–$8</td><td>$2–$6</td><td><strong>$5–$12</strong></td></tr>
    <tr><td>Laminate</td><td>$2–$6</td><td>$2–$5</td><td><strong>$4.50–$10</strong></td></tr>
    <tr><td>Engineered hardwood</td><td>$4–$15</td><td>$3–$10</td><td><strong>$9–$18</strong></td></tr>
    <tr><td>Solid hardwood</td><td>$6–$20</td><td>$5–$10</td><td><strong>$12–$25</strong></td></tr>
    <tr><td>Porcelain / ceramic tile</td><td>$2–$15</td><td>$6–$16</td><td><strong>$10–$25</strong></td></tr>
    <tr><td>Natural stone tile</td><td>$5–$20</td><td>$8–$16</td><td><strong>$15–$28</strong></td></tr>
    <tr><td>Carpet (incl. pad)</td><td>$2–$6</td><td>$1.50–$3</td><td><strong>$4–$9</strong></td></tr>
  </tbody>
</table>
<div class="guide-callout"><p><strong>Rule of thumb:</strong> click-together floors (LVP, laminate) are the cheapest to install because they go down fast; nail- and glue-down hardwood costs more in labor; and tile costs the most because it's skilled masonry work built up in layers on site.</p></div>
<p>For the deep dive on each material, see our dedicated guides: <a href="/guides/lvp-installation-cost-orange-county">LVP installation cost</a>, <a href="/guides/laminate-installation-cost-orange-county">laminate installation cost</a>, <a href="/guides/cost-to-install-hardwood-floors-orange-county">hardwood installation cost</a>, <a href="/guides/tile-installation-cost-orange-county">tile installation cost</a>, and <a href="/guides/carpet-installation-cost-orange-county">carpet installation cost</a>.</p>

<h2>Labor vs. material: where the money goes</h2>
<p>On budget-friendly floors, labor and material split roughly evenly. As the material gets more premium, the slab or plank takes a bigger share — but tile is the exception: even with inexpensive porcelain, the setter's labor is usually the largest line on the bid. Orange County labor rates reflect Southern California's cost of living and the licensed, insured crews that quality work (and your manufacturer's warranty) requires.</p>

<h2>The line items people forget</h2>
<ul>
  <li><strong>Tear-out and disposal:</strong> removing carpet or vinyl runs about $1–$2/sq ft; demoing old glued tile or a vintage mortar bed can run $2–$5/sq ft.</li>
  <li><strong>Subfloor prep:</strong> most SoCal homes sit on concrete slabs. Out-of-flat slabs need self-leveling underlayment ($1–$4/sq ft where required), and wood floors over concrete may need moisture mitigation.</li>
  <li><strong>Stairs:</strong> priced per step, not per square foot — typically $50–$150 per step installed depending on the material and nosing details.</li>
  <li><strong>Transitions, trim &amp; baseboards:</strong> reducers, T-moldings, and quarter round or new base to finish the perimeter.</li>
  <li><strong>Furniture:</strong> moving and resetting furniture is usually a modest per-room or hourly charge — or free square footage you can save by clearing rooms yourself.</li>
</ul>

<h2>Real project examples</h2>
<table>
  <caption>Estimated installed cost by project — Orange County, 2027</caption>
  <thead><tr><th>Project</th><th>Area</th><th>LVP</th><th>Engineered hardwood</th><th>Porcelain tile</th></tr></thead>
  <tbody>
    <tr><td>Bedroom</td><td>~200 sq ft</td><td>$1,000–$2,400</td><td>$1,800–$3,600</td><td>$2,000–$3,600</td></tr>
    <tr><td>Main living areas</td><td>~1,000 sq ft</td><td>$5,000–$12,000</td><td>$9,000–$18,000</td><td>$10,000–$19,000</td></tr>
    <tr><td>Whole home</td><td>~2,000 sq ft</td><td>$10,000–$22,000</td><td>$18,000–$36,000</td><td>$20,000–$37,000</td></tr>
  </tbody>
</table>
<p>Ranges assume standard installation with typical prep; tear-out, stairs, and extensive leveling are additional. Replacing floors through the whole house? See our <a href="/guides/whole-house-flooring-cost-orange-county">whole-house flooring cost guide</a> — large projects price differently than single rooms.</p>

<h2>What drives flooring installation cost up or down</h2>
<ul>
  <li><strong>The material itself</strong> — the single biggest lever. Stone-look porcelain and wide-plank hardwood sit at the top; click-together LVP and laminate at the bottom.</li>
  <li><strong>What's coming out:</strong> carpet is cheap to remove; glued wood or mortar-bed tile is not.</li>
  <li><strong>Slab condition:</strong> leveling and crack isolation are the most common "surprise" costs on SoCal concrete.</li>
  <li><strong>Layout:</strong> stairs, lots of small rooms and closets, diagonal or herringbone patterns, and tight transitions all add labor.</li>
  <li><strong>Project size:</strong> bigger is cheaper per square foot — one crew mobilization, one setup, less cutting waste per room.</li>
</ul>

<h2>How to save without cutting corners</h2>
<ul>
  <li><strong>Match the material to the room:</strong> waterproof LVP or tile where water lives, and save hardwood for living spaces. Our <a href="/guides/best-waterproof-flooring">waterproof flooring guide</a> covers the tradeoffs.</li>
  <li><strong>Do adjacent rooms at once</strong> — mobilizing a crew once is cheaper per square foot than repeat visits.</li>
  <li><strong>Buy material and installation together</strong> from one source so nothing gets marked up twice and one company owns the result.</li>
  <li><strong>Measure first:</strong> know your real square footage before comparing bids — see <a href="/guides/how-to-measure-a-room-for-flooring">how to measure a room for flooring</a>, or use our <a href="/guides/flooring-cost-calculator">flooring cost calculator</a>.</li>
</ul>
<p>Ready to look at options? Browse <a href="/shop?category=lvp-plank">luxury vinyl plank</a>, <a href="/shop?category=porcelain-tile">porcelain tile</a>, <a href="/shop?category=engineered-hardwood">engineered hardwood</a>, and <a href="/shop?category=broadloom-carpet">carpet</a>, or visit our Anaheim showroom at 1440 S. State College Blvd #6M.</p>
`,
    footer_html: `<p><em>Figures are typical Orange County market ranges for 2027 and are provided for planning only — they are not a quote. Actual cost depends on material selection, subfloor condition, and site specifics. For exact pricing, <a href="/installation">request a free estimate</a> or call (714) 999-0009. Roma Flooring Designs is licensed, bonded, and insured (CA Lic #830966).</em></p>`,
    faq: [
      ['How much does flooring installation cost per square foot in Orange County?', 'In 2027, installed flooring in Orange County typically runs $5–$25 per square foot depending on material: about $5–$12 for luxury vinyl plank, $4.50–$10 for laminate, $9–$18 for engineered hardwood, $12–$25 for solid hardwood, $10–$25 for porcelain tile, and $4–$9 for carpet, materials and labor combined.'],
      ['What is the cheapest flooring to have professionally installed?', 'Carpet and click-together floors — laminate and luxury vinyl plank — are the least expensive to install, typically $4–$12 per square foot all-in. They go down quickly without mortar or nails, which keeps the labor share low.'],
      ['How much is flooring installation labor only?', 'In Orange County, labor alone typically runs $2–$6 per square foot for LVP and laminate, $3–$10 for hardwood, and $6–$16 for tile, plus prep. Tear-out of the old floor is usually a separate $1–$5 per square foot depending on what is coming out.'],
      ['Does new flooring include removing the old floor?', 'Tear-out and disposal is usually a separate line item — roughly $1–$2 per square foot for carpet or vinyl and $2–$5 for glued or mortar-set tile. A good estimate itemizes it clearly; ours always do.'],
      ['Do you provide free flooring installation estimates in Orange County?', 'Yes. Roma Flooring Designs provides free, no-obligation in-home estimates throughout Orange County and neighboring LA and Riverside counties from our Anaheim showroom. Call (714) 999-0009 or request one online.'],
    ],
    related: ['lvp-plank', 'porcelain-tile', 'engineered-hardwood', 'laminate', 'broadloom-carpet'],
  },
  {
    slug: 'whole-house-flooring-cost-orange-county',
    title: 'Whole-House Flooring Replacement Cost in Orange County (2027)',
    h1: 'How Much Does It Cost to Replace the Flooring in an Entire House?',
    meta_title: 'Whole-House Flooring Replacement Cost in Orange County (2027) | Roma Flooring Designs',
    meta_description: 'What it costs to replace all the flooring in a house in Orange County in 2027 — by home size and material, stairs, furniture, phasing vs. one project, and timelines. Free in-home estimates.',
    intro_html: `<p><strong>Replacing the flooring in an entire Orange County home typically costs $10,000–$40,000 in 2027</strong>, depending on the size of the house and the material. For a 2,000-square-foot home, continuous luxury vinyl plank throughout usually lands around <strong>$10,000–$22,000 installed</strong>; engineered hardwood around <strong>$18,000–$36,000</strong>; and porcelain tile throughout around <strong>$20,000–$37,000</strong>. Mixing materials — tile in baths and laundry, wood or LVP everywhere else — lands in between.</p>
<p>Whole-house projects price differently than single rooms: one crew mobilization, one tear-out, continuous runs with fewer transitions — the per-square-foot number comes down as the project grows. Below is how to budget by home size and material, what stairs and furniture add, and how long you'll live with the work. For a firm number, <a href="/installation">request a free in-home estimate</a> — we measure every room and price the whole project upfront.</p>`,
    content_html: `
<h2>Whole-house flooring cost by home size</h2>
<table>
  <caption>Estimated installed cost, flooring throughout — Orange County, 2027</caption>
  <thead><tr><th>Home size</th><th>Luxury vinyl plank</th><th>Engineered hardwood</th><th>Porcelain tile</th></tr></thead>
  <tbody>
    <tr><td>~1,000 sq ft condo</td><td>$5,500–$12,000</td><td>$9,000–$18,000</td><td>$10,000–$19,000</td></tr>
    <tr><td>~1,500 sq ft house</td><td>$8,000–$17,000</td><td>$13,500–$27,000</td><td>$15,000–$28,000</td></tr>
    <tr><td>~2,000 sq ft house</td><td>$10,000–$22,000</td><td>$18,000–$36,000</td><td>$20,000–$37,000</td></tr>
    <tr><td>~3,000 sq ft house</td><td>$15,000–$33,000</td><td>$27,000–$54,000</td><td>$30,000–$55,000</td></tr>
  </tbody>
</table>
<div class="guide-callout"><p><strong>Rule of thumb:</strong> take the installed per-square-foot rate for your material — roughly <strong>$5–$11 for LVP, $9–$18 for engineered hardwood, $10–$19 for standard porcelain</strong> — and multiply by your home's floorable area. Whole-house projects usually land near the lower-middle of the range because large continuous jobs are more efficient per square foot than single rooms.</p></div>
<p>Ranges assume standard installation with typical prep over sound subfloors; tear-out, stairs, and extensive leveling are additional (covered below). Per-material details live in our <a href="/guides/lvp-installation-cost-orange-county">LVP</a>, <a href="/guides/cost-to-install-hardwood-floors-orange-county">hardwood</a>, and <a href="/guides/tile-installation-cost-orange-county">tile</a> cost guides.</p>

<h2>One floor throughout, or a mix?</h2>
<p>The strong local trend is <strong>one continuous floor through the main living areas</strong> — usually waterproof LVP or wood-look porcelain — because continuous flooring makes a house read larger and eliminates transitions. A classic Orange County spec: LVP or engineered hardwood through the living spaces and bedrooms, porcelain tile in bathrooms and laundry. Mixing this way often costs <em>less</em> than tiling everything, while putting the fully waterproof surface only where water actually lives. See our <a href="/guides/best-waterproof-flooring">waterproof flooring guide</a> for how the materials compare in wet areas.</p>

<h2>What a whole-house bid includes beyond the floor</h2>
<ul>
  <li><strong>Tear-out and disposal of every room:</strong> about $1–$2/sq ft for carpet or vinyl, $2–$5/sq ft for glued wood or old tile. On a 2,000 sq ft home that's a real line item — $2,000–$6,000 is common when old tile is involved.</li>
  <li><strong>Stairs:</strong> priced per step — typically <strong>$50–$150 per step installed</strong> depending on material, nosing, and whether risers are wrapped. A standard 13-step staircase adds roughly $700–$2,000.</li>
  <li><strong>Subfloor prep:</strong> self-leveling on out-of-flat slabs ($1–$4/sq ft where required) and moisture mitigation under wood on concrete.</li>
  <li><strong>Transitions, trim &amp; baseboards:</strong> whole-house jobs often include new baseboards or quarter round throughout — worth pricing both ways.</li>
  <li><strong>Furniture moving:</strong> crews typically move and reset furniture room by room for a modest per-room or hourly charge; packing closets and breakables is on you.</li>
  <li><strong>Appliances &amp; toilets:</strong> disconnecting/resetting refrigerators, washers, and toilets (for bathroom tile) is usually itemized.</li>
</ul>

<h2>All at once, or phased room by room?</h2>
<p><strong>Doing the whole house at once is meaningfully cheaper per square foot.</strong> One mobilization, one tear-out and haul-away, one material order from a single dye lot, and long continuous runs instead of patchwork — that efficiency is why whole-house bids come in below the sum of room-by-room projects. It's also the only way to get truly seamless floors, since separate orders risk lot-to-lot color variation.</p>
<p>Phasing still makes sense when you're living in the home and need rooms to retreat to, or when budget timing matters. If you phase: buy <em>all</em> the material up front from one lot and store it, then phase only the labor. We sequence whole-home installs room by room so the house stays livable either way.</p>

<h2>How long does a whole-house flooring project take?</h2>
<table>
  <caption>Typical active installation time, ~2,000 sq ft home — Orange County, 2027</caption>
  <thead><tr><th>Material</th><th>Typical duration</th><th>Notes</th></tr></thead>
  <tbody>
    <tr><td>Luxury vinyl plank / laminate</td><td>3–5 days</td><td>Click-float goes fast; walk on it same day</td></tr>
    <tr><td>Engineered / solid hardwood</td><td>5–10 days</td><td>Nail or glue-down is slower; site-finished adds cure time</td></tr>
    <tr><td>Porcelain tile throughout</td><td>2–3 weeks</td><td>Mortar and grout cure between stages</td></tr>
  </tbody>
</table>
<p>Add time for tear-out (usually the first 1–2 days) and material lead time before work starts. We give you a firm schedule with your quote, sequenced so bedrooms are done first (or last) as you prefer.</p>

<h2>Is new flooring worth it when selling?</h2>
<p>Worn carpet and dated tile are among the first things buyers (and appraisers) notice, and continuous modern flooring is one of the most visible upgrades per dollar in Southern California listings. Waterproof LVP has become the default choice for pre-sale refreshes — low cost, fast install, broad appeal — while real hardwood tends to carry the most weight in higher-end neighborhoods. If you're prepping a home for market, say so at the estimate: material selection for resale is a different conversation than material selection for the next 20 years in your own home.</p>

<h2>How to keep a whole-house project on budget</h2>
<ul>
  <li><strong>Go continuous with one mid-range material</strong> rather than premium in some rooms and builder-grade in others — it looks more expensive than it is.</li>
  <li><strong>Put tile only where it earns its labor premium</strong> (baths, laundry) and run LVP or wood everywhere else.</li>
  <li><strong>Order everything at once</strong> from one dye lot with 10% overage — repairs and phasing both depend on it.</li>
  <li><strong>Clear what you can yourself</strong> — closets, breakables, and small furniture reduce the crew's reset time.</li>
  <li><strong>Buy material and installation together</strong> so the measure, the order, and the install are one accountable scope. One company, one warranty, no finger-pointing.</li>
</ul>
<p>Start with the material: browse <a href="/shop?category=lvp-plank">luxury vinyl plank</a>, <a href="/shop?category=engineered-hardwood">engineered hardwood</a>, and <a href="/shop?category=porcelain-tile">porcelain tile</a>, or bring your floor plan to our Anaheim showroom at 1440 S. State College Blvd #6M and we'll scope the whole project in one visit.</p>
`,
    footer_html: `<p><em>Figures are typical Orange County market ranges for 2027 and are provided for planning only — they are not a quote. Actual cost depends on material selection, subfloor condition, stairs, and site specifics. For exact pricing on your home, <a href="/installation">request a free in-home estimate</a> or call (714) 999-0009. Roma Flooring Designs is licensed, bonded, and insured (CA Lic #830966).</em></p>`,
    faq: [
      ['How much does it cost to replace all the flooring in a 2,000 sq ft house?', 'In Orange County in 2027, replacing the flooring in a 2,000 sq ft home typically costs $10,000–$22,000 in luxury vinyl plank, $18,000–$36,000 in engineered hardwood, and $20,000–$37,000 in porcelain tile, installed. Tear-out, stairs, and subfloor leveling are the usual additions.'],
      ['What is the cheapest way to replace flooring in a whole house?', 'Continuous click-together luxury vinyl plank or laminate throughout is the least expensive professionally installed option — typically $5–$11 per square foot all-in. Doing the entire house in one project rather than room by room also lowers the per-square-foot cost.'],
      ['Is it cheaper to do all the flooring at once?', 'Yes. One crew mobilization, one tear-out, one single-lot material order, and long continuous runs make a whole-house project meaningfully cheaper per square foot than the same rooms done separately — and it is the only way to guarantee seamless color across rooms.'],
      ['How long does it take to replace flooring in an entire house?', 'For a typical 2,000 sq ft Orange County home: 3–5 days for luxury vinyl plank or laminate, 5–10 days for hardwood, and 2–3 weeks for tile throughout, plus tear-out and material lead time. Work is sequenced room by room so the home stays livable.'],
      ['Do flooring installers move furniture?', 'Yes — crews typically move and reset furniture room by room for a modest per-room or hourly charge. Clearing closets, electronics, and breakables yourself before install day keeps that cost down. We spell out furniture handling in every whole-home estimate.'],
      ['Does replacing flooring increase home value?', 'Continuous, modern flooring is one of the most visible upgrades per dollar when selling — worn carpet and dated tile are the first things buyers notice. Waterproof LVP is the most common pre-sale choice for cost and speed; hardwood carries the most weight in higher-end neighborhoods.'],
    ],
    related: ['lvp-plank', 'engineered-hardwood', 'porcelain-tile', 'laminate'],
  },
  {
    slug: 'lvp-installation-cost-orange-county',
    title: 'LVP Flooring Installation Cost in Orange County (2027)',
    h1: 'How Much Does LVP (Vinyl Plank) Installation Cost in Orange County?',
    meta_title: 'LVP Flooring Installation Cost in Orange County (2027) | Roma Flooring Designs',
    meta_description: 'What luxury vinyl plank installation costs in Orange County in 2027 — material and labor per square foot, click vs. glue-down, whole-home pricing, and what drives the bid. Free local estimates.',
    intro_html: `<p><strong>In Orange County, installed luxury vinyl plank (LVP) typically runs $5–$12 per square foot in 2027</strong> — roughly $2–$8/sq ft for the plank itself plus $2–$6/sq ft for professional labor. A straightforward 1,000-square-foot main floor in a quality rigid-core plank usually lands between <strong>$5,000 and $9,000</strong>, and a whole 2,000-square-foot home between <strong>$10,000 and $22,000</strong>. That makes LVP the least expensive way to get durable, fully waterproof floors professionally installed.</p>
<p>The spread comes down to the plank you choose, click-float versus glue-down, and how much prep your slab needs. Below is how each piece prices in the local market. For an exact figure, <a href="/installation">request a free, no-obligation estimate</a> — we measure, check slab flatness, and price the whole job upfront.</p>`,
    content_html: `
<h2>LVP cost breakdown (per square foot, installed)</h2>
<table>
  <caption>Typical installed cost per square foot — Orange County, 2027</caption>
  <thead><tr><th>Component</th><th>Budget</th><th>Mid-range</th><th>Premium</th></tr></thead>
  <tbody>
    <tr><td>LVP material (plank)</td><td>$2–$3.50</td><td>$3.50–$5.50</td><td>$5.50–$8+</td></tr>
    <tr><td>Installation labor (click-float)</td><td>$2–$3</td><td>$3–$4</td><td>$4–$5</td></tr>
    <tr><td>Installation labor (glue-down)</td><td>$3–$4</td><td>$4–$5</td><td>$5–$6</td></tr>
    <tr><td>Subfloor prep / leveling</td><td>$0–$1</td><td>$1–$2</td><td>$2–$4</td></tr>
    <tr><td>Old floor removal &amp; disposal</td><td>$1–$2 (carpet/vinyl)</td><td>$2–$4 (old tile)</td><td>$4–$5 (mortar-bed tile)</td></tr>
  </tbody>
</table>
<div class="guide-callout"><p><strong>Rule of thumb:</strong> for a quality rigid-core click plank over a reasonably flat slab, budget about <strong>$5–$9 per square foot all-in</strong>. Glue-down installs, herringbone layouts, and heavy slab prep push toward $10–$12.</p></div>
<p>Not sure LVP is the right call? Our <a href="/guides/lvp-vs-laminate">LVP vs. laminate comparison</a> and <a href="/guides/best-waterproof-flooring">waterproof flooring guide</a> cover where vinyl plank wins and where it doesn't.</p>

<h2>Click-float vs. glue-down</h2>
<p><strong>Click-float</strong> — planks lock to each other and float over a pad — is the standard residential install: fastest, cheapest, and forgiving over minor slab imperfections. <strong>Glue-down</strong> costs more in labor and adhesive but sits quieter underfoot, handles rolling loads and big temperature swings better, and is the usual spec for commercial spaces and very large open runs. Most Orange County homes are well served by a quality rigid-core click plank; we'll tell you at the measure if your layout genuinely needs glue-down.</p>

<h2>What drives LVP installation cost up or down</h2>
<ul>
  <li><strong>Plank quality:</strong> wear layer (12–22 mil), core type (WPC/SPC), and attached pad separate a $2.50 plank from a $7 one. On floors you'll walk for 15 years, the wear layer is where the money matters.</li>
  <li><strong>Slab flatness:</strong> floating floors telegraph dips and highs. Self-leveling underlayment is the most common surprise line on SoCal concrete — $1–$4/sq ft where it's needed.</li>
  <li><strong>What's coming out:</strong> carpet is cheap to remove; glued vinyl or old tile is not.</li>
  <li><strong>Stairs:</strong> LVP stairs are finish carpentry — flush nosings, wrapped treads and risers — typically $50–$100 per step installed.</li>
  <li><strong>Layout:</strong> herringbone and mixed-width patterns add roughly 15–25% to labor; lots of small rooms and closets mean more cuts per square foot than one open run.</li>
  <li><strong>Trim:</strong> new baseboards or quarter round around the whole perimeter is often worth bundling into the job.</li>
</ul>

<h2>Real project examples</h2>
<table>
  <caption>Estimated installed cost by project size — Orange County, 2027</caption>
  <thead><tr><th>Project</th><th>Area</th><th>Standard plank</th><th>Premium / glue-down</th></tr></thead>
  <tbody>
    <tr><td>Bedroom</td><td>~200 sq ft</td><td>$1,000–$1,800</td><td>$1,800–$2,400</td></tr>
    <tr><td>Living areas</td><td>~500 sq ft</td><td>$2,500–$4,500</td><td>$4,500–$6,000</td></tr>
    <tr><td>Main floor</td><td>~1,000 sq ft</td><td>$5,000–$9,000</td><td>$9,000–$12,000</td></tr>
    <tr><td>Whole home</td><td>~2,000 sq ft</td><td>$10,000–$17,000</td><td>$17,000–$22,000</td></tr>
  </tbody>
</table>
<p>Ranges assume typical prep over a sound, reasonably flat slab; tear-out and leveling are additional. Flooring the whole house? Whole-home runs price more efficiently — see our <a href="/guides/whole-house-flooring-cost-orange-county">whole-house flooring cost guide</a>. <a href="/installation">Book a free in-home estimate</a> for a measured number.</p>

<h2>Why LVP is the value play — and when it isn't</h2>
<p>LVP's labor runs a third to half of tile's because planks click together instead of being set in mortar — that's the whole cost story. For the money you get a fully waterproof, scratch-resistant floor that handles kids, pets, and beach sand without complaint. Where it gives ground: it won't match tile's decades of life or sun-resistance in west-facing rooms, and it doesn't carry hardwood's warmth or resale weight in higher-end neighborhoods. Our <a href="/guides/flooring-installation-cost-orange-county">flooring installation cost overview</a> puts all the materials side by side.</p>

<h2>Do you need a permit to install LVP?</h2>
<p><strong>Generally no</strong> — swapping flooring finishes is cosmetic work in Orange County cities, with no permit required for a like-for-like floor replacement. Permits only enter the picture if the project grows into wall, plumbing, or electrical changes.</p>

<h2>How long does LVP installation take?</h2>
<p>Click-float LVP is the fastest professional floor there is: a typical <strong>1,000-square-foot main floor takes 1–3 days</strong> including tear-out and prep, and a whole 2,000-square-foot home usually runs <strong>3–5 days</strong>. You can walk on it the same day it goes down. We give you a firm timeline with your quote.</p>

<h2>How to save without cutting corners</h2>
<ul>
  <li><strong>Spend on the wear layer, not the pattern:</strong> a 20-mil plank in a standard look outlasts a 12-mil plank in a designer look.</li>
  <li><strong>Stick with click-float</strong> unless your space genuinely needs glue-down.</li>
  <li><strong>Do adjacent rooms at once</strong> — one mobilization beats repeat visits.</li>
  <li><strong>Order 10% overage from one lot</strong> — see <a href="/guides/how-to-measure-a-room-for-flooring">how to measure a room for flooring</a> — so future repairs never depend on matching a discontinued plank.</li>
  <li><strong>Buy material and installation together</strong> so the measure, the order, and the install are one accountable scope.</li>
</ul>
<p>Ready to look at real planks? <a href="/shop?category=lvp-plank">Browse luxury vinyl plank</a> in our catalog, or visit our Anaheim showroom at 1440 S. State College Blvd #6M.</p>
`,
    footer_html: `<p><em>Figures are typical Orange County market ranges for 2027 and are provided for planning only — they are not a quote. Actual cost depends on the plank you choose, slab condition, and site specifics. For exact pricing, <a href="/installation">request a free estimate</a> or call (714) 999-0009. Roma Flooring Designs is licensed, bonded, and insured (CA Lic #830966).</em></p>`,
    faq: [
      ['How much does LVP installation cost per square foot in Orange County?', 'In 2027, installed luxury vinyl plank in Orange County typically runs $5–$12 per square foot — about $2–$8 for the plank plus $2–$6 for professional labor. A quality rigid-core click plank over a flat slab usually lands at $5–$9 all-in.'],
      ['How much does it cost to install LVP in a 1,000 sq ft house?', 'A 1,000 sq ft LVP installation in Orange County typically costs $5,000–$9,000 in a standard rigid-core plank, or up to $12,000 with premium plank, glue-down installation, or significant slab prep. Tear-out of the old floor is usually an additional $1–$4 per square foot.'],
      ['Is LVP cheaper to install than laminate?', 'They are close. Laminate material can run slightly cheaper, and labor is similar — both are click-together floating floors at roughly $2–$5 per square foot to install. LVP\'s advantage is being fully waterproof, which is why it has largely replaced laminate in kitchens, baths, and whole-home installs.'],
      ['Is glue-down or click LVP better?', 'Click-float is the residential standard — faster, cheaper, and forgiving over minor slab imperfections. Glue-down costs $1–$2 more per square foot but sits quieter, handles rolling loads and large open runs better, and is the usual commercial spec.'],
      ['How long does LVP installation take?', 'Click-float LVP installs fast: about 1–3 days for a 1,000 sq ft main floor including tear-out and prep, and 3–5 days for a whole 2,000 sq ft home. The floor can be walked on the same day it goes down.'],
      ['Does LVP installation require a permit?', 'No — a like-for-like flooring swap is cosmetic work in Orange County cities and does not require a permit. Permits only come into play if the project expands into wall, plumbing, or electrical changes.'],
    ],
    related: ['lvp-plank', 'laminate'],
  },
  {
    slug: 'carpet-installation-cost-orange-county',
    title: 'Carpet Installation Cost in Orange County (2027)',
    h1: 'How Much Does Carpet Installation Cost in Orange County?',
    meta_title: 'Carpet Installation Cost in Orange County (2027) | Roma Flooring Designs',
    meta_description: 'What carpet installation costs in Orange County in 2027 — carpet, pad, and labor per square foot, bedrooms vs. whole home, stairs, and what moves the bid. Free local estimates.',
    intro_html: `<p><strong>In Orange County, installed carpet typically runs $4–$9 per square foot in 2027</strong> — roughly $2–$6/sq ft for the carpet and pad plus $1.50–$3/sq ft for professional labor. A 200-square-foot bedroom usually lands between <strong>$800 and $1,800</strong>, and carpeting three bedrooms and a hallway (~700 sq ft) between <strong>$2,800 and $6,300</strong>. That makes carpet the least expensive professionally installed floor — and the fastest.</p>
<p>Carpet is also the one flooring still commonly quoted <strong>per square yard</strong> (1 sq yd = 9 sq ft), so a "$40/yard installed" bid is about $4.45/sq ft — worth converting before comparing quotes. Below is how the local market prices carpet, pad, and labor. For an exact figure, <a href="/installation">request a free in-home estimate</a>.</p>`,
    content_html: `
<h2>Carpet cost breakdown (per square foot, installed)</h2>
<table>
  <caption>Typical installed cost per square foot — Orange County, 2027</caption>
  <thead><tr><th>Component</th><th>Budget</th><th>Mid-range</th><th>Premium</th></tr></thead>
  <tbody>
    <tr><td>Carpet (material)</td><td>$1.50–$2.50</td><td>$2.50–$4</td><td>$4–$7+</td></tr>
    <tr><td>Pad / cushion</td><td>$0.50–$0.75</td><td>$0.75–$1</td><td>$1–$1.50</td></tr>
    <tr><td>Installation labor</td><td>$1.50–$2</td><td>$2–$2.50</td><td>$2.50–$3</td></tr>
    <tr><td>Old carpet removal &amp; disposal</td><td colspan="3">$0.50–$1 (the cheapest tear-out in flooring)</td></tr>
  </tbody>
</table>
<div class="guide-callout"><p><strong>Rule of thumb:</strong> quality mid-range carpet with a good pad lands around <strong>$5–$7 per square foot installed</strong> in Orange County. The pad is the cheapest upgrade on the bid — a better pad makes a mid-range carpet feel premium and last longer.</p></div>
<p>Choosing the carpet itself — fiber, pile, face weight — is its own decision; our <a href="/guides/carpet-buying-guide">carpet buying guide</a> covers it in detail.</p>

<h2>What drives carpet installation cost up or down</h2>
<ul>
  <li><strong>Fiber and face weight:</strong> builder-grade polyester is the value floor; heavier nylon and wool run multiples of it.</li>
  <li><strong>Pad upgrade:</strong> thicker rebond or memory-foam pad adds $0.25–$0.75/sq ft and is usually worth it in bedrooms and stairs.</li>
  <li><strong>Stairs:</strong> carpeted stairs are the economical stair option — typically $20–$50 per step installed depending on wrap style (waterfall vs. fully wrapped bullnose).</li>
  <li><strong>Seams and layout:</strong> rooms wider than the 12-ft roll need seams placed and matched; patterned carpet needs extra material for pattern match.</li>
  <li><strong>Furniture:</strong> crews move and reset furniture for a modest per-room charge — carpet is usually installed with furniture shuffled room to room, so homes stay livable.</li>
</ul>

<h2>Real project examples</h2>
<table>
  <caption>Estimated installed cost by project — Orange County, 2027</caption>
  <thead><tr><th>Project</th><th>Area</th><th>Mid-range carpet</th><th>Premium carpet</th></tr></thead>
  <tbody>
    <tr><td>Bedroom</td><td>~200 sq ft</td><td>$1,000–$1,400</td><td>$1,400–$1,800</td></tr>
    <tr><td>3 bedrooms + hall</td><td>~700 sq ft</td><td>$3,500–$4,900</td><td>$4,900–$6,300</td></tr>
    <tr><td>Upstairs + staircase</td><td>~900 sq ft + 13 steps</td><td>$4,800–$6,800</td><td>$6,800–$9,000</td></tr>
    <tr><td>Whole home</td><td>~2,000 sq ft</td><td>$8,000–$13,000</td><td>$13,000–$18,000</td></tr>
  </tbody>
</table>
<p>Ranges include carpet, pad, and labor with typical prep; tear-out and furniture moving are usually small separate line items. Mixing carpet bedrooms with hard-surface living areas? See our <a href="/guides/whole-house-flooring-cost-orange-county">whole-house flooring cost guide</a> and <a href="/guides/flooring-installation-cost-orange-county">all-materials cost comparison</a>.</p>

<h2>How long does carpet installation take?</h2>
<p>Carpet is the fastest floor there is: a bedroom takes <strong>a couple of hours</strong>, and a typical whole-home carpet job wraps in <strong>one to two days</strong> including tear-out. You can walk on it immediately. No permit is required — flooring replacement is cosmetic work in Orange County cities.</p>

<h2>How to save without cutting corners</h2>
<ul>
  <li><strong>Put the upgrade in the pad,</strong> not the carpet — it's the cheapest line on the bid and does the most for feel and wear.</li>
  <li><strong>Use carpet where it wins</strong> — bedrooms and stairs — and waterproof <a href="/guides/lvp-installation-cost-orange-county">LVP</a> or tile in living areas and wet rooms.</li>
  <li><strong>Do all the carpet rooms at once</strong> — one crew mobilization and one roll order beats room-by-room.</li>
  <li><strong>Convert per-yard quotes to per-foot</strong> (divide by 9) before comparing bids, and confirm pad and tear-out are itemized.</li>
</ul>
<p>Ready to feel the options? <a href="/shop?category=broadloom-carpet">Browse broadloom carpet</a> or visit our Anaheim showroom at 1440 S. State College Blvd #6M.</p>
`,
    footer_html: `<p><em>Figures are typical Orange County market ranges for 2027 and are provided for planning only — they are not a quote. Actual cost depends on the carpet and pad you choose and site specifics. For exact pricing, <a href="/installation">request a free estimate</a> or call (714) 999-0009. Roma Flooring Designs is licensed, bonded, and insured (CA Lic #830966).</em></p>`,
    faq: [
      ['How much does carpet installation cost per square foot in Orange County?', 'In 2027, installed carpet in Orange County typically runs $4–$9 per square foot — carpet and pad at $2–$6 plus $1.50–$3 for professional labor. Quality mid-range carpet with a good pad usually lands around $5–$7 per square foot all-in.'],
      ['How much does it cost to carpet a bedroom?', 'A typical 200 sq ft bedroom costs about $800–$1,800 installed in Orange County depending on the carpet grade — most mid-range jobs land near $1,000–$1,400 including pad and labor.'],
      ['How much does it cost to carpet a whole house?', 'Carpeting a 2,000 sq ft home throughout typically runs $8,000–$18,000 installed in Orange County. Most homes mix carpet bedrooms with hard-surface living areas, which changes the blend — a free in-home measure gives you the exact number.'],
      ['Does carpet installation include the pad and removing old carpet?', 'Pad is normally included in the quoted price; tear-out of old carpet is usually a small separate line at about $0.50–$1 per square foot — the cheapest removal in flooring. A good estimate itemizes both.'],
      ['How long does carpet installation take?', 'A bedroom takes a couple of hours and a whole home usually one to two days including tear-out. Carpet can be walked on immediately, and crews typically move furniture room to room so the home stays livable.'],
    ],
    related: ['broadloom-carpet'],
  },
  {
    slug: 'laminate-installation-cost-orange-county',
    title: 'Laminate Flooring Installation Cost in Orange County (2027)',
    h1: 'How Much Does Laminate Flooring Installation Cost in Orange County?',
    meta_title: 'Laminate Flooring Installation Cost in Orange County (2027) | Roma Flooring Designs',
    meta_description: 'What laminate flooring installation costs in Orange County in 2027 — material and labor per square foot, laminate vs. LVP, whole-home pricing, and what moves the bid. Free local estimates.',
    intro_html: `<p><strong>In Orange County, installed laminate flooring typically runs $4.50–$10 per square foot in 2027</strong> — roughly $2–$6/sq ft for the plank plus $2–$5/sq ft for professional labor. A 1,000-square-foot main floor usually lands between <strong>$4,500 and $8,500</strong>, and a whole 2,000-square-foot home between <strong>$9,000 and $18,000</strong>. With luxury vinyl, that makes laminate one of the two least expensive ways to get a professionally installed wood-look floor.</p>
<p>Laminate installs exactly like click-together LVP — a floating floor over a pad — so the labor side of the bid is nearly identical. The decision between them is about the material, not the install cost. Below is how laminate prices in the local market and when it beats vinyl plank. For an exact figure, <a href="/installation">request a free, no-obligation estimate</a>.</p>`,
    content_html: `
<h2>Laminate cost breakdown (per square foot, installed)</h2>
<table>
  <caption>Typical installed cost per square foot — Orange County, 2027</caption>
  <thead><tr><th>Component</th><th>Budget</th><th>Mid-range</th><th>Premium</th></tr></thead>
  <tbody>
    <tr><td>Laminate (plank)</td><td>$2–$3</td><td>$3–$4.50</td><td>$4.50–$6+</td></tr>
    <tr><td>Underlayment / moisture barrier</td><td>$0.25–$0.50</td><td>$0.50–$0.75</td><td>$0.75–$1</td></tr>
    <tr><td>Installation labor</td><td>$2–$3</td><td>$3–$4</td><td>$4–$5</td></tr>
    <tr><td>Subfloor prep / leveling</td><td>$0–$1</td><td>$1–$2</td><td>$2–$4</td></tr>
    <tr><td>Old floor removal &amp; disposal</td><td>$1–$2 (carpet/vinyl)</td><td>$2–$4 (old tile)</td><td>$4–$5 (mortar-bed tile)</td></tr>
  </tbody>
</table>
<div class="guide-callout"><p><strong>Rule of thumb:</strong> quality 12mm laminate over a reasonably flat slab budgets about <strong>$5–$8 per square foot all-in</strong> in Orange County. On SoCal concrete slabs, a moisture barrier under the pad is non-negotiable — laminate's wood core is the part water can hurt.</p></div>

<h2>Laminate vs. LVP: same install, different material</h2>
<p>Both are floating click floors with nearly identical labor, so the choice comes down to the plank. <strong>Laminate</strong> wins on scratch resistance and underfoot feel — its dense fiberboard core feels more like wood and its wear layer shrugs off dogs and dragged chairs better than most vinyl. <strong>LVP</strong> wins on water: it's fully waterproof, while even "water-resistant" laminate has a wood-based core with limits on standing water. The Orange County pattern: laminate in bedrooms and living areas, <a href="/guides/lvp-installation-cost-orange-county">LVP</a> or tile where water lives. Our <a href="/guides/lvp-vs-laminate">LVP vs. laminate comparison</a> goes deeper.</p>

<h2>What drives laminate installation cost up or down</h2>
<ul>
  <li><strong>Plank quality:</strong> thickness (8–12mm), AC abrasion rating (AC3–AC5), and embossed-in-register texture separate a $2 plank from a $6 one.</li>
  <li><strong>Slab flatness:</strong> like all floating floors, laminate telegraphs dips — self-leveling underlayment is the most common surprise line on SoCal concrete.</li>
  <li><strong>What's coming out:</strong> carpet is cheap to remove; glued vinyl or old tile is not.</li>
  <li><strong>Stairs:</strong> laminate stairs are finish carpentry with flush nosings — typically $50–$150 per step installed.</li>
  <li><strong>Trim:</strong> transitions, quarter round, or new baseboards around the perimeter are often worth bundling into the job.</li>
</ul>

<h2>Real project examples</h2>
<table>
  <caption>Estimated installed cost by project size — Orange County, 2027</caption>
  <thead><tr><th>Project</th><th>Area</th><th>Standard laminate</th><th>Premium laminate</th></tr></thead>
  <tbody>
    <tr><td>Bedroom</td><td>~200 sq ft</td><td>$900–$1,400</td><td>$1,400–$2,000</td></tr>
    <tr><td>Main floor</td><td>~1,000 sq ft</td><td>$4,500–$6,500</td><td>$6,500–$8,500</td></tr>
    <tr><td>Whole home</td><td>~2,000 sq ft</td><td>$9,000–$13,000</td><td>$13,000–$18,000</td></tr>
  </tbody>
</table>
<p>Ranges assume typical prep over a sound, reasonably flat slab; tear-out, stairs, and leveling are additional. Comparing across materials? See the <a href="/guides/flooring-installation-cost-orange-county">all-materials cost comparison</a> and the <a href="/guides/whole-house-flooring-cost-orange-county">whole-house flooring cost guide</a>.</p>

<h2>How long does laminate installation take — and do you need a permit?</h2>
<p>Same as LVP: a 1,000-square-foot main floor takes <strong>1–3 days</strong> including tear-out and prep, a whole home <strong>3–5 days</strong>, and you can walk on it the same day. No permit — a like-for-like flooring swap is cosmetic work in Orange County cities.</p>

<h2>How to save without cutting corners</h2>
<ul>
  <li><strong>Buy the AC rating, not the brand name:</strong> an AC4 plank in a standard look outwears an AC3 plank in a designer look.</li>
  <li><strong>Never skip the moisture barrier on concrete</strong> — it's under a dollar per square foot and protects the whole floor.</li>
  <li><strong>Do adjacent rooms at once</strong> — one mobilization beats repeat visits.</li>
  <li><strong>Order 10% overage from one lot</strong> — see <a href="/guides/how-to-measure-a-room-for-flooring">how to measure a room for flooring</a>.</li>
</ul>
<p>Ready to compare planks? <a href="/shop?category=laminate">Browse laminate flooring</a> or visit our Anaheim showroom at 1440 S. State College Blvd #6M.</p>
`,
    footer_html: `<p><em>Figures are typical Orange County market ranges for 2027 and are provided for planning only — they are not a quote. Actual cost depends on the plank you choose, slab condition, and site specifics. For exact pricing, <a href="/installation">request a free estimate</a> or call (714) 999-0009. Roma Flooring Designs is licensed, bonded, and insured (CA Lic #830966).</em></p>`,
    faq: [
      ['How much does laminate flooring installation cost per square foot in Orange County?', 'In 2027, installed laminate in Orange County typically runs $4.50–$10 per square foot — about $2–$6 for the plank plus $2–$5 for professional labor. Quality 12mm laminate over a flat slab usually lands at $5–$8 all-in.'],
      ['Is laminate cheaper to install than LVP?', 'Slightly, on average — the planks can cost a bit less and the labor is nearly identical since both are floating click floors. The real difference is the material: LVP is fully waterproof, while laminate wins on scratch resistance and a more wood-like feel.'],
      ['How much does it cost to install laminate in a 1,000 sq ft house?', 'A 1,000 sq ft laminate installation in Orange County typically costs $4,500–$8,500 depending on plank quality and prep. Tear-out of the old floor is usually an additional $1–$4 per square foot depending on what is coming out.'],
      ['Does laminate need underlayment on concrete?', 'Yes — on SoCal concrete slabs laminate needs a pad with a moisture barrier (or a separate vapor barrier), because its fiberboard core is wood-based. It is under a dollar per square foot and protects the entire floor.'],
      ['How long does laminate installation take?', 'About 1–3 days for a 1,000 sq ft main floor and 3–5 days for a whole home, including tear-out and prep. It is a floating floor, so you can walk on it the same day, and no permit is required for a flooring swap.'],
    ],
    related: ['laminate', 'lvp-plank'],
  },
];

async function upsertGuide(g) {
  const filter_json = { faq: g.faq, related: g.related };
  const sql = `
    INSERT INTO landing_pages
      (type, slug, title, h1, meta_title, meta_description, intro_html, content_html, footer_html,
       filter_json, is_indexable, content_status, created_at, updated_at)
    VALUES
      ('guide', $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, true, 'reviewed', now(), now())
    ON CONFLICT (slug) DO UPDATE SET
      title = EXCLUDED.title, h1 = EXCLUDED.h1, meta_title = EXCLUDED.meta_title,
      meta_description = EXCLUDED.meta_description, intro_html = EXCLUDED.intro_html,
      content_html = EXCLUDED.content_html, footer_html = EXCLUDED.footer_html,
      filter_json = EXCLUDED.filter_json, is_indexable = true, content_status = 'reviewed',
      updated_at = now()
    RETURNING slug, (xmax = 0) AS inserted`;
  const params = [g.slug, g.title, g.h1, g.meta_title, g.meta_description,
    g.intro_html, g.content_html, g.footer_html, JSON.stringify(filter_json)];
  if (DRY) { console.log(`[dry-run] would upsert guide: ${g.slug}`); return; }
  const res = await pool.query(sql, params);
  const row = res.rows[0];
  console.log(`${row.inserted ? 'INSERTED' : 'UPDATED '} guide: /guides/${row.slug}`);
}

(async () => {
  try {
    for (const g of GUIDES) await upsertGuide(g);
    console.log(`\nDone. ${GUIDES.length} install cost guide(s) processed.`);
  } catch (e) {
    console.error('Failed:', e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
