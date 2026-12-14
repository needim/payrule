import fc from "fast-check";

// Baseline and each candidate must see the same generated examples.
fc.configureGlobal({ seed: 42 });
