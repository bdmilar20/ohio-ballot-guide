const noComments = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow code comments",
    },
    schema: [],
    messages: {
      unexpected: "Code comments are disallowed; preserve rationale in a test, a clearer name, or CLAUDE.md.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === "Shebang") continue;
          context.report({
            loc: comment.loc,
            messageId: "unexpected",
          });
        }
      },
    };
  },
};

export default noComments;
