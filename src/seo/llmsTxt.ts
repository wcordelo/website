import { RESUME_DATA } from '../data/resume';

/**
 * llms.txt is generated at build (see `emitSeoArtifacts` in vite.config.ts) so the
 * availability line always matches `identity.availability` in resume.json.
 */
export function buildLlmsTxt(base: string) {
  const site = base.replace(/\/$/, '');
  return `# William Lopez-Cordero

> AI Enablement & IT Lead at Handl Health, based in Los Angeles and working remotely. Focus: AI enablement, workflow automation, and IT operations.

William leads AI adoption across Operations, Customer Success, Sales, Marketing, and Legal. He trains employees, administers Claude Enterprise and connectors, manages AI governance, researches agentic engineering for product data integrity, and runs IT as the sole lead. His Handl Health work delivers 2× business value relative to AI spend, not doubled employee productivity.

## Background
- Handl Health: AI Enablement & IT Lead, May 2026–Present.
- Bello: Founding Engineer, July 2023–May 2026. Production platform serving 60K+ users; Blueprint Protocol generated $2M+ in revenue; AI content pipelines powered 1M+ downloads.
- Elphi: Co-Founder & Head of Architecture, 2018–2023. Mortgage platform reduced origination time by 30%+; engineering team grew from 2 to 10+. Supported SOC 2 audit efforts with Drata and JAMF.
- MIT: BS Aerospace Engineering, 2014–2019. Earlier work includes NASA JPL, MIT Space Systems Lab, and Lockheed Martin’s Skunk Works.
- Availability: ${RESUME_DATA.identity.availability}. No exact start date announced.

## Pages
- [Home](${site}/): Current focus, selected results, and areas of work.
- [Work and experience](${site}/work): Case studies, career history, and projects.
- [About](${site}/about): Background, responsibilities, and tools.
- [Contact and FAQ](${site}/contact): Contact composer and factual answers about William’s work. The composer reports its current delivery availability.
`;
}
