// Database initializer for the CIS 3339 Data Platform backend.
//
// Usage (from the backend folder):
//   npm run db:init
//
// What it does:
//   - Validates the backend .env configuration before any write.
//   - Upserts the organization whose _id equals ORG_ID.
//   - Upserts the two demo logins (viewer + editor) with bcrypt hashes.
//   - Inserts 15 sample clients, 15 services, and 15 events (linked to
//     services, with registered clients) if they do not already exist.
//
// It is repeatable and non-destructive: it never drops the database,
// never clears a collection, and uses stable IDs derived from ORG_ID so a
// second run does not create duplicates. Existing sample records are left
// as they are (only missing ones are created).

const path = require('path');
const crypto = require('crypto');

// Load backend/.env no matter which folder the command is run from
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const { orgs, users, clients, services, events } = require('../models/models');

const SALT_ROUNDS = 10;
const ORG_NAME = 'Community Center';

// ---------------------------------------------------------------------------
// 1. Configuration checks (no database writes happen before these pass)
// ---------------------------------------------------------------------------
const REQUIRED_VARS = [
  'MONGO_URL',
  'ORG_ID',
  'JWT_SECRET',
  'SEED_VIEWER_USERNAME',
  'SEED_VIEWER_PASSWORD',
  'SEED_EDITOR_USERNAME',
  'SEED_EDITOR_PASSWORD'
];

function validateConfig() {
  const problems = [];

  REQUIRED_VARS.forEach((name) => {
    if (!process.env[name] || !process.env[name].trim()) {
      problems.push(`${name} is missing or empty`);
    }
  });

  const url = process.env.MONGO_URL || '';
  if (url && !/^mongodb(\+srv)?:\/\//.test(url)) {
    problems.push('MONGO_URL must start with mongodb:// or mongodb+srv://');
  }
  if (/[<>]/.test(url)) {
    problems.push('MONGO_URL still contains <placeholder> text');
  }

  const orgId = process.env.ORG_ID || '';
  if (orgId && !/^[a-fA-F0-9]{24}$/.test(orgId)) {
    problems.push('ORG_ID must be a 24-character hex MongoDB ObjectId');
  }

  if (
    process.env.SEED_VIEWER_USERNAME &&
    process.env.SEED_VIEWER_USERNAME === process.env.SEED_EDITOR_USERNAME
  ) {
    problems.push('SEED_VIEWER_USERNAME and SEED_EDITOR_USERNAME must differ');
  }

  return problems;
}

// Show only the host part of the connection string (no user, password, or query)
function describeMongoHost(url) {
  const match = url.match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/);
  return match ? match[1] : '(unparsed host)';
}

// Stable ObjectId for a sample record, derived from ORG_ID + a fixed key.
// Same ORG_ID + same key => same _id on every run (prevents duplicates).
function stableId(key) {
  const hex = crypto
    .createHash('sha1')
    .update(`${process.env.ORG_ID}:${key}`)
    .digest('hex')
    .slice(0, 24);
  return new mongoose.Types.ObjectId(hex);
}

// ---------------------------------------------------------------------------
// 2. Seed helpers
// ---------------------------------------------------------------------------

// Insert the document only if no document with this _id exists yet.
// Validates against the existing Mongoose schema before writing.
// Returns 'created' or 'exists'.
async function insertIfMissing(Model, doc) {
  await new Model(doc).validate();
  const result = await Model.updateOne(
    { _id: doc._id },
    { $setOnInsert: doc },
    { upsert: true }
  );
  return result.upsertedCount > 0 ? 'created' : 'exists';
}

// Make sure a login exists in this org with the right role and password.
// Re-hashes only if the stored hash no longer matches the .env password,
// so repeated runs leave a correct account untouched.
async function upsertUser(username, password, role, orgId) {
  const existing = await users.find({ username, org: orgId });

  if (existing.length > 1) {
    console.warn(
      `  ! Warning: ${existing.length} users named "${username}" exist in this org. ` +
        'Login uses the first match; remove the extras manually.'
    );
  }

  const user = existing[0];

  if (!user) {
    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    const doc = {
      _id: stableId(`user:${username}`),
      username,
      password: hash,
      role,
      org: orgId
    };
    await new users(doc).validate();
    await users.create(doc);
    return 'created';
  }

  const passwordOk =
    typeof user.password === 'string' &&
    user.password.startsWith('$2') &&
    (await bcrypt.compare(password, user.password));

  const update = {};
  if (!passwordOk) update.password = await bcrypt.hash(password, SALT_ROUNDS);
  if (user.role !== role) update.role = role;

  if (Object.keys(update).length === 0) return 'unchanged';

  await users.updateOne({ _id: user._id }, { $set: update });
  return 'updated';
}

// ---------------------------------------------------------------------------
// 3. Main
// ---------------------------------------------------------------------------
async function main() {
  const problems = validateConfig();
  if (problems.length) {
    console.error('db:init stopped - fix backend/.env first:');
    problems.forEach((p) => console.error(`  - ${p}`));
    process.exit(1);
  }

  const orgId = new mongoose.Types.ObjectId(process.env.ORG_ID);

  console.log('db:init starting');
  console.log(`  Mongo host: ${describeMongoHost(process.env.MONGO_URL)}`);
  console.log(`  ORG_ID:     ${process.env.ORG_ID}`);

  mongoose.set('strictQuery', false);
  await mongoose.connect(process.env.MONGO_URL, {
    serverSelectionTimeoutMS: 15000
  });
  console.log(`  Database:   ${mongoose.connection.name}`);

  const summary = [];

  // Organization (upsert by _id = ORG_ID; existing name is kept)
  await new orgs({ _id: orgId, name: ORG_NAME }).validate();
  const orgResult = await orgs.updateOne(
    { _id: orgId },
    { $setOnInsert: { name: ORG_NAME } },
    { upsert: true }
  );
  summary.push(['org', orgResult.upsertedCount > 0 ? 'created' : 'exists']);

  // Demo logins
  summary.push([
    `user "${process.env.SEED_VIEWER_USERNAME}" (viewer)`,
    await upsertUser(
      process.env.SEED_VIEWER_USERNAME,
      process.env.SEED_VIEWER_PASSWORD,
      'viewer',
      orgId
    )
  ]);
  summary.push([
    `user "${process.env.SEED_EDITOR_USERNAME}" (editor)`,
    await upsertUser(
      process.env.SEED_EDITOR_USERNAME,
      process.env.SEED_EDITOR_PASSWORD,
      'editor',
      orgId
    )
  ]);

  // ---- Sample data: 15 clients, 15 services, 15 events -------------------
  // Enough rows to demonstrate table pagination (10 rows per page).
  // Each record has a stable _id (stableId('client:N') etc.), so re-running
  // db:init reports "exists" instead of adding duplicates. Records 1 of each
  // keep the same IDs as the first version of this script.

  // Clients (schema requires firstName, lastName, phoneNumber.primary,
  // address.city, and a non-empty orgs array)
  // [firstName, lastName, phone, line1, city, zip]
  const clientRows = [
    ['Maria', 'Lopez', '7135550101', '100 Main St', 'Houston', '77002'],
    ['James', 'Nguyen', '7135550102', '200 Bellaire Blvd', 'Houston', '77036'],
    [
      'Aisha',
      'Johnson',
      '2815550103',
      '300 Bay Area Blvd',
      'Pasadena',
      '77504'
    ],
    ['Carlos', 'Ramirez', '7135550104', '410 Airline Dr', 'Houston', '77022'],
    ['Linh', 'Tran', '2815550105', '520 Wilcrest Dr', 'Houston', '77072'],
    ['Robert', 'Williams', '7135550106', '630 Lyons Ave', 'Houston', '77020'],
    ['Fatima', 'Khan', '2815550107', '740 Highway 6', 'Sugar Land', '77478'],
    ['David', 'Brown', '7135550108', '850 Telephone Rd', 'Houston', '77023'],
    ['Sofia', 'Garcia', '2815550109', '960 Spencer Hwy', 'Pasadena', '77502'],
    ['Michael', 'Davis', '7135550110', '1070 Cullen Blvd', 'Houston', '77004'],
    ['Grace', 'Okafor', '2815550111', '1180 Fry Rd', 'Katy', '77449'],
    ['Daniel', 'Pham', '7135550112', '1290 Beechnut St', 'Houston', '77036'],
    ['Emily', 'Wilson', '2815550113', '1300 FM 1960', 'Humble', '77338'],
    [
      'Jose',
      'Hernandez',
      '7135550114',
      '1410 Navigation Blvd',
      'Houston',
      '77011'
    ],
    ['Hannah', 'Lee', '2815550115', '1520 Texas Ave', 'Baytown', '77520']
  ];
  const countyFor = { 'Sugar Land': 'Fort Bend' };

  const sampleClients = clientRows.map(
    ([firstName, lastName, phone, line1, city, zip], i) => ({
      _id: stableId(`client:${i + 1}`),
      firstName,
      lastName,
      email: `${firstName}.${lastName}@example.com`.toLowerCase(),
      phoneNumber: { primary: phone },
      address: { line1, city, county: countyFor[city] || 'Harris', zip },
      orgs: [orgId]
    })
  );

  // Services: [name, description, status]
  const serviceRows = [
    [
      'Food Pantry',
      'Weekly grocery distribution for registered clients',
      'Active'
    ],
    ['Health Screening', 'Blood pressure and glucose checks', 'Active'],
    ['Flu Vaccination', 'Seasonal flu shots for adults and children', 'Active'],
    ['Job Readiness Workshop', 'Resume help and interview practice', 'Active'],
    ['ESL Classes', 'English as a Second Language classes', 'Active'],
    ['Tax Preparation', 'Free help filing federal tax returns', 'Inactive'],
    [
      'Legal Aid Clinic',
      'Free consultations with volunteer attorneys',
      'Active'
    ],
    ['Childcare Assistance', 'Help finding and paying for childcare', 'Active'],
    ['Senior Meals', 'Hot lunches for seniors 60 and older', 'Active'],
    [
      'Utility Bill Assistance',
      'One-time help with electric and water bills',
      'Inactive'
    ],
    ['Computer Literacy', 'Basic computer and internet skills class', 'Active'],
    [
      'Mental Health Counseling',
      'Free counseling sessions with licensed staff',
      'Active'
    ],
    ['Clothing Closet', 'Free seasonal clothing for families', 'Active'],
    ['Housing Referral', 'Referrals to affordable housing programs', 'Active'],
    ['Youth Tutoring', 'After-school homework help for grades 1-12', 'Inactive']
  ];

  const sampleServices = serviceRows.map(([name, description, status], i) => ({
    _id: stableId(`service:${i + 1}`),
    name,
    description,
    status,
    org: orgId
  }));

  // Events: [name, description, line1, city, zip, daysFromToday]
  // Dates are spread from about 8 weeks ago to 6 weeks ahead, so the
  // dashboard (events from the last two months) and upcoming lists both
  // have data. Event 1 keeps its original fixed date.
  const eventRows = [
    [
      'Community Health Fair',
      'Free screenings and service sign-ups',
      '100 Main St',
      'Houston',
      '77002',
      null
    ],
    [
      'Fall Food Drive',
      'Grocery distribution and pantry sign-ups',
      '410 Airline Dr',
      'Houston',
      '77022',
      -56
    ],
    [
      'Flu Shot Clinic',
      'Walk-in flu vaccinations',
      '1070 Cullen Blvd',
      'Houston',
      '77004',
      -49
    ],
    [
      'Job Fair',
      'Meet local employers hiring now',
      '520 Wilcrest Dr',
      'Houston',
      '77072',
      -42
    ],
    [
      'ESL Open House',
      'Meet teachers and register for classes',
      '200 Bellaire Blvd',
      'Houston',
      '77036',
      -35
    ],
    [
      'Legal Aid Day',
      'Free consultations with volunteer attorneys',
      '630 Lyons Ave',
      'Houston',
      '77020',
      -28
    ],
    [
      'Senior Lunch Social',
      'Hot lunch and activities for seniors',
      '960 Spencer Hwy',
      'Pasadena',
      '77502',
      -21
    ],
    [
      'Back to Basics Computer Class',
      'Intro to computers and email',
      '1180 Fry Rd',
      'Katy',
      '77449',
      -14
    ],
    [
      'Family Clothing Giveaway',
      'Free winter clothing for families',
      '850 Telephone Rd',
      'Houston',
      '77023',
      -7
    ],
    [
      'Wellness Workshop',
      'Stress management and counseling info',
      '740 Highway 6',
      'Sugar Land',
      '77478',
      -3
    ],
    [
      'Holiday Meal Distribution',
      'Holiday meal boxes for registered families',
      '100 Main St',
      'Houston',
      '77002',
      7
    ],
    [
      'Housing Resource Fair',
      'Affordable housing programs and referrals',
      '1410 Navigation Blvd',
      'Houston',
      '77011',
      14
    ],
    [
      'Utility Help Night',
      'Apply for utility bill assistance',
      '1300 FM 1960',
      'Humble',
      '77338',
      21
    ],
    [
      'Tax Prep Kickoff',
      'Early sign-ups for free tax preparation',
      '1520 Texas Ave',
      'Baytown',
      '77520',
      35
    ],
    [
      'Youth Tutoring Sign-Up',
      'Register students for spring tutoring',
      '300 Bay Area Blvd',
      'Pasadena',
      '77504',
      42
    ]
  ];

  const today = new Date();
  today.setUTCHours(15, 0, 0, 0);
  const daysFromToday = (days) => new Date(today.getTime() + days * 86400000);

  const sampleEvents = eventRows.map(
    ([name, description, line1, city, zip, days], i) => ({
      _id: stableId(`event:${i + 1}`),
      org: orgId,
      name,
      // event i uses service i, plus the Food Pantry on every third event
      services:
        i % 3 === 0 && i !== 0
          ? [sampleServices[i]._id, sampleServices[0]._id]
          : [sampleServices[i]._id],
      date:
        days === null ? new Date('2026-12-12T15:00:00Z') : daysFromToday(days),
      address: { line1, city, county: countyFor[city] || 'Harris', zip },
      description,
      // 1 to 5 registered clients per event, rotating through the clients
      attendees: Array.from(
        { length: (i % 5) + 1 },
        (_, k) => sampleClients[(i + k * 3) % sampleClients.length]._id
      )
    })
  );

  // Insert whatever is missing; existing records are left untouched
  const seedGroups = [
    ['clients', clients, sampleClients],
    ['services', services, sampleServices],
    ['events', events, sampleEvents]
  ];
  for (const [label, Model, docs] of seedGroups) {
    let created = 0;
    for (const doc of docs) {
      if ((await insertIfMissing(Model, doc)) === 'created') created += 1;
    }
    summary.push([
      `${label} (${docs.length} samples)`,
      `${created} created, ${docs.length - created} exist`
    ]);
  }

  console.log('db:init complete:');
  summary.forEach(([what, result]) =>
    console.log(`  ${what.padEnd(34)} ${result}`)
  );
}

main()
  .then(() => mongoose.disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    // Log only the error type and message (never the URI or passwords)
    console.error(`db:init failed: ${err.name}: ${err.message}`);
    try {
      await mongoose.disconnect();
    } catch (e) {
      // ignore disconnect errors during failure handling
    }
    process.exit(1);
  });
