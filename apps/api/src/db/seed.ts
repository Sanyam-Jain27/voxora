import bcrypt from 'bcryptjs';
import { pool } from './pool';
import { slugify } from '../utils/text';

type TopicSeed = [title: string, category: string, keywords: string[]];

const topics: TopicSeed[] = [
  // Technology
  ["Artificial intelligence will replace more jobs than it creates", "Technology", ["ai", "jobs", "automation", "employment", "future"]],
  ["Social media does more harm than good for teenagers", "Technology", ["social media", "teenagers", "mental health", "screen time"]],
  ["AI generated content should be labeled by law", "Technology", ["ai", "deepfake", "content", "labeling", "regulation"]],
  ["Data privacy is dead in the age of big tech", "Technology", ["privacy", "data", "big tech", "surveillance"]],
  ["Open source software is better than proprietary software", "Technology", ["open source", "software", "proprietary", "community"]],
  ["Cryptocurrency is the future of money", "Technology", ["crypto", "bitcoin", "money", "blockchain", "currency"]],
  ["Self driving cars are ready for Indian roads", "Technology", ["self driving", "autonomous", "cars", "roads", "safety"]],
  ["Children should learn coding as a school subject", "Technology", ["coding", "children", "school", "education", "programming"]],

  // Economy
  ["The gig economy is an opportunity not exploitation", "Economy", ["gig", "freelance", "workers", "delivery", "jobs"]],
  ["Universal basic income is a good idea", "Economy", ["ubi", "income", "welfare", "poverty", "automation"]],
  ["Startups are better than government jobs for young graduates", "Economy", ["startup", "government job", "graduates", "career", "risk"]],
  ["A cashless economy is the right path for India", "Economy", ["cashless", "upi", "digital payments", "cash", "india"]],
  ["Billionaires should pay a wealth tax", "Economy", ["wealth tax", "billionaires", "inequality", "tax", "rich"]],
  ["Inflation hurts the middle class the most", "Economy", ["inflation", "middle class", "prices", "savings", "cost of living"]],
  ["Globalization is better than protectionism", "Economy", ["globalization", "protectionism", "trade", "tariffs", "import"]],
  ["Young people should invest in the stock market early", "Economy", ["stock market", "investing", "youth", "savings", "risk"]],

  // Social
  ["Social media influencers have a harmful impact on society", "Social", ["influencers", "social media", "society", "fame", "youth"]],
  ["The education system fails to prepare students for real life", "Social", ["education", "students", "skills", "exams", "real life"]],
  ["Cancel culture is accountability not mob justice", "Social", ["cancel culture", "accountability", "mob", "online", "justice"]],
  ["Marks and grades should be abolished", "Social", ["marks", "grades", "exams", "students", "learning"]],
  ["Work life balance is a myth", "Social", ["work life balance", "burnout", "stress", "jobs", "lifestyle"]],
  ["Mental health awareness in colleges is not enough", "Social", ["mental health", "college", "stress", "counseling", "students"]],
  ["Gender equality in the workplace is still far away", "Social", ["gender", "equality", "workplace", "women", "pay gap"]],
  ["Online learning is as effective as classroom learning", "Social", ["online learning", "classroom", "education", "remote", "students"]],

  // Policy
  ["One nation one election is good for India", "Policy", ["elections", "one nation one election", "democracy", "india", "governance"]],
  ["Voting should be compulsory", "Policy", ["voting", "compulsory", "democracy", "turnout", "elections"]],
  ["Electric vehicles should replace petrol cars by 2035", "Policy", ["electric vehicles", "ev", "petrol", "pollution", "climate"]],
  ["Reservation should be based on economic criteria", "Policy", ["reservation", "economic", "criteria", "equality", "education"]],
  ["Nuclear energy is better than renewable energy", "Policy", ["nuclear", "renewable", "energy", "climate", "power"]],
  ["Single use plastic should be banned completely", "Policy", ["plastic", "ban", "environment", "pollution", "waste"]],
  ["Governments should regulate social media platforms", "Policy", ["regulation", "social media", "government", "misinformation", "free speech"]],
  ["Private companies should run public transport", "Policy", ["privatization", "public transport", "government", "efficiency", "cities"]],

  // Career
  ["A college degree is still necessary for a successful career", "Career", ["degree", "college", "career", "skills", "education"]],
  ["Specialists win over generalists in the long run", "Career", ["specialist", "generalist", "career", "skills", "growth"]],
  ["Freshers should prioritize learning over salary", "Career", ["freshers", "salary", "learning", "first job", "growth"]],
  ["Remote work is better than office work", "Career", ["remote work", "office", "productivity", "hybrid", "work from home"]],
  ["Job hopping is good for career growth", "Career", ["job hopping", "career", "growth", "salary", "loyalty"]],
  ["Soft skills matter more than technical skills", "Career", ["soft skills", "technical skills", "communication", "career", "hiring"]],
  ["Entrepreneurship is better than a corporate job", "Career", ["entrepreneurship", "corporate", "business", "risk", "career"]],
  ["A four day work week should become the standard", "Career", ["four day week", "productivity", "work", "burnout", "jobs"]],
];

const testUsers = [
  { email: "alice@voxora.test", name: "Alice" },
  { email: "bob@voxora.test", name: "Bob" },
  { email: "carol@voxora.test", name: "Carol" },
  { email: "dave@voxora.test", name: "Dave" },
  { email: "erin@voxora.test", name: "Erin" },
];

async function seed() {
  for (const [title, category, keywords] of topics) {
    await pool.query(
      'INSERT INTO topics (title, slug, category, keywords) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [title, slugify(title), category, keywords]
    );
  }

  const hash = await bcrypt.hash("Test@1234", 10);
  for (const u of testUsers) {
    await pool.query(
      'INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [u.email, hash, u.name]
    );
  }

  const t = await pool.query('SELECT COUNT(*)::int AS n FROM topics');
  const u = await pool.query('SELECT COUNT(*)::int AS n FROM users');
  console.log('Topics in database:', t.rows[0].n);
  console.log('Users in database:', u.rows[0].n);
}

seed()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error('Seed failed:', err);
    await pool.end();
    process.exit(1);
  });
