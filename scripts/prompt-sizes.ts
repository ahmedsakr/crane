import { promptVariants, totalChars } from "../test/support/prompt-variants.ts";

const size = (chars: number) => `${chars} chars, ~${Math.round(chars / 4)} tokens`;

for (const [variant, sections] of Object.entries(promptVariants())) {
  console.log(`${variant}: ${size(totalChars(sections))}`);
  for (const section of sections) {
    console.log(`  ${section.label}: ${size(section.chars)}`);
    for (const brief of section.briefs) console.log(`    ${brief.label}: ${size(brief.chars)}`);
  }
}
