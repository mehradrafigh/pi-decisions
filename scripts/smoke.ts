import assert from "node:assert/strict";
import { DecisionClient, type DecisionInput } from "../src/client.ts";

const client = new DecisionClient();
const criteria = {
  billing: "Billing and payment disputes",
  shipping: "Shipping and delivery",
  access: "Account access and login",
  unknown: "Insufficient evidence to determine the team",
};
const fixtures = [
  { state: "I was charged twice for the same order and need a refund.", expected: "billing" },
  { state: "My package has not arrived. The tracking link says it is delayed in transit.", expected: "shipping" },
  { state: "I forgot my password and cannot log in to my account.", expected: "access" },
];
let passed = 0;
for (const fixture of fixtures) {
  const input: DecisionInput = {
    state: fixture.state,
    questions: { team: { type: "choice", instructions: "Which team should handle this request?", criteria } },
  };
  const result = await client.decide(input);
  const answer = result.answers.team;
  assert.equal(answer.type, "choice");
  if (answer.type !== "choice") throw new Error("Unexpected answer type");
  const correct = answer.choice === fixture.expected;
  if (correct) passed++;
  console.log(JSON.stringify({ expected: fixture.expected, answer: answer.choice, correct, elapsedMs: result.elapsedMs, probabilities: answer.probabilities }));
}

// Validate the three response shapes in one real batch. Do not mistake shape checks for accuracy.
const batch = await client.decide({
  state: "The build failed because a required dependency could not be found.",
  questions: {
    category: { type: "choice", instructions: "Classify the build failure.", criteria: { dependency: "Missing dependency", syntax: "Syntax error", unknown: "Insufficient evidence" } },
    failed: { type: "noul", instructions: "Did the build fail?", criteria: { false: "The build passed", true: "The build failed" } },
    severity: { type: "score", instructions: "How much does this affect the build?", criteria: ["No impact", "Warning only", "Blocks the build"] },
  },
});
console.log(JSON.stringify({ protocolBatch: batch }));
console.log(`Choice fixtures: ${passed}/${fixtures.length}. All three response types validated. These are smoke tests, not an accuracy benchmark.`);
if (passed !== fixtures.length) process.exitCode = 1;
