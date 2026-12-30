// Compile-time prompt text globals supplied by scripts/prompt-markdown.mjs through
// tsdown's define option. Every prompts/<lower-kebab>.md file compiles to its
// __PROMPT_<UPPER_SNAKE>__ counterpart; update this list when adding a source.
declare const __PROMPT_CREATE_GOAL_DESCRIPTION__: string
declare const __PROMPT_GET_GOAL_DESCRIPTION__: string
declare const __PROMPT_GOAL_CHECKPOINT__: string
declare const __PROMPT_GOAL_CONTINUATION_HANDOFF__: string
declare const __PROMPT_GOAL_CONTINUATION_RESUME__: string
declare const __PROMPT_GOAL_EXECUTION__: string
declare const __PROMPT_GOAL_EXECUTION_REPLACEMENT__: string
declare const __PROMPT_GOAL_OBJECTIVE_CURRENT__: string
declare const __PROMPT_GOAL_OBJECTIVE_TRUST__: string
declare const __PROMPT_GOAL_OBJECTIVE_UPDATED__: string
declare const __PROMPT_GOAL_REPEATED_OBSERVATION__: string
declare const __PROMPT_VERIFIER_SYSTEM__: string
declare const __PROMPT_GOAL_ADJUSTMENT__: string
declare const __PROMPT_GOAL_WORK_SUMMARY__: string
declare const __PROMPT_GOAL_STARTUP__: string
declare const __PROMPT_GOAL_TODO_DESCRIPTION__: string
declare const __PROMPT_GOAL_TODO_REMINDER__: string
declare const __PROMPT_GOAL_TODO_CONTINUATION__: string
declare const __PROMPT_GOAL_PLANNER__: string
declare const __PROMPT_BLOCK_REVIEWER__: string
