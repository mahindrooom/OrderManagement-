// First-boot data. SKU Master is always seeded when empty; demo suppliers only in DEMO_MODE.
const SKUS = [
  ['PLK-VEG-POT-01', 'Potato Agra Fresh (ज्योति आलू)', 'Vegetables', 'kg', 22.5, 'Grade A, 45mm+ size, dry skin'],
  ['PLK-VEG-ONI-02', 'Onion Nashik Red (लाल प्याज)', 'Vegetables', 'kg', 28, 'Nashik origin, double patti, dry'],
  ['PLK-VEG-TOM-03', 'Tomato Hybrid Grade-A (टमाटर)', 'Vegetables', 'kg', 24, 'Semi-ripe firm, red, 80-100g'],
  ['PLK-VEG-CAP-04', 'Capsicum Green Shimla (हरी शिमला मिर्च)', 'Vegetables', 'kg', 45, 'Dark green, 3-4 lobes, unblemished'],
  ['PLK-VEG-BHI-05', 'Bhindi / Okra Tender (भिंडी)', 'Vegetables', 'kg', 38, 'Tender 3-4 inch, snaps easily, no fibres'],
  ['PLK-VEG-PAL-06', 'Palak Hydro / Desi Leafy (पालक)', 'Vegetables', 'kg', 26, 'Fresh green leaves, no yellowing, bunched'],
  ['PLK-VEG-CAU-07', 'Cauliflower Medium (फूलगोभी)', 'Vegetables', 'kg', 32, 'Compact white curd, green jacket leaves'],
  ['PLK-FRU-BAN-08', 'Robusta Banana Semi-Ripe (केला)', 'Fruits', 'kg', 30, 'Robusta, colour stage 3.5 to 4'],
  ['PLK-FRU-POM-09', 'Pomegranate Bhagwa Fresh (अनार)', 'Fruits', 'kg', 110, 'Bhagwa export grade, ruby red arils'],
  ['PLK-VEG-COR-10', 'Coriander Fresh Leaves (धनिया पत्ती)', 'Vegetables', 'kg', 40, 'Fresh, roots intact, aromatic'],
  ['PLK-VEG-GIN-11', 'Ginger Old Mature (अदरक)', 'Vegetables', 'kg', 75, 'Washed, low fibre, firm rhizomes'],
  ['PLK-VEG-GAR-12', 'Garlic Desi Regular (लहसुन)', 'Vegetables', 'kg', 140, 'M.P. origin, dry cloves, tight skin'],
];

const DEMO_VENDORS = [
  ['v_ramesh', 'Ramesh Mandi Traders', 'ramesh.traders@example.com', '+919820111223', ['PLK-VEG-POT-01', 'PLK-VEG-ONI-02', 'PLK-VEG-TOM-03'], [4.8, 4.9, 4.9, 4.8]],
  ['v_suresh', 'Suresh Greenfield Agro', 'suresh.agro@example.com', '+919820222334', ['PLK-VEG-POT-01', 'PLK-VEG-PAL-06', 'PLK-VEG-CAP-04', 'PLK-VEG-TOM-03'], [4.9, 4.5, 4.8, 4.9]],
  ['v_patil', 'APMC Patil & Sons', 'patil.apmc@example.com', '+919820333445', ['PLK-VEG-POT-01', 'PLK-VEG-ONI-02', 'PLK-VEG-BHI-05', 'PLK-VEG-CAU-07'], [4.6, 4.7, 4.6, 4.6]],
  ['v_kisan', 'Kisan Fresh Fruits Hub', 'kisan.fruits@example.com', '+919820444556', ['PLK-FRU-BAN-08', 'PLK-FRU-POM-09'], [4.8, 4.6, 4.7, 4.8]],
];

export async function seed(store, { demo }) {
  const now = new Date().toISOString();
  if (store.all('skus').length === 0) {
    for (const [sku_code, item_name, category, unit, benchmark_rate, mandi_spec] of SKUS)
      await store.put('skus', { id: sku_code, sku_code, item_name, category, unit, benchmark_rate, mandi_spec, active: true, updated_at: now });
    console.log(`[seed] SKU Master seeded with ${SKUS.length} SKUs`);
  }
  if (demo && store.all('vendors').length === 0) {
    for (const [id, name, email, phone, supplied_skus, [quality, price, fill_rate, delivery_time]] of DEMO_VENDORS)
      await store.put('vendors', { id, name, email, phone, supplied_skus, ratings: { quality, price, fill_rate, delivery_time }, active: true, created_at: now, created_by: 'seed' });
    console.log(`[seed] ${DEMO_VENDORS.length} demo suppliers added (DEMO_MODE)`);
  }
}
