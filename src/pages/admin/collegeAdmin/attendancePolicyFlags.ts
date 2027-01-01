// The "Optional rules" part of the policy form (Minimum attendance, Marking allowed for, Late after) is hidden.
// Nothing calculates or enforces these values yet; they wait for Product (D-03 threshold, D-04 late and credit,
// D-05 deadline and lock). The database columns and every saved value stay as they are. When Product approves
// the rules, set this to true and the section, and the "Rules" line on each policy card, come back.
export const SHOW_OPTIONAL_RULES = false;
