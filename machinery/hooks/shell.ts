/**
 * Just enough shell parsing for the guards: split a Bash command into simple
 * commands (at `;`, `&&`, `||`, `|`, `&` and newlines, outside quotes) and
 * each into words, with quotes removed. Commands inside `$(…)`, backticks and
 * `sh -c '…'` (or bash, zsh) are returned too, so they can't hide a command.
 *
 * It is not a full shell parser. The guards use it to recognise commands they
 * care about, and stay conservative where it can't tell.
 */

export function simpleCommands(command: string): string[][] {
  const result: string[][] = [];
  for (const words of split(command)) {
    if (words.length === 0) continue;
    result.push(words);
    const program = words[0].split("/").pop();
    if (["sh", "bash", "zsh", "dash"].includes(program ?? "")) {
      const c = words.indexOf("-c");
      if (c !== -1 && words[c + 1] !== undefined) result.push(...simpleCommands(words[c + 1]));
    }
  }
  return result;
}

function split(command: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  const nested: string[] = [];

  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    commands.push(words);
    words = [];
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "\\" && i + 1 < command.length) {
      if (command[i + 1] !== "\n") word += command[i + 1];
      inWord = true;
      i++;
    } else if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? command.length : end;
      word += command.slice(i + 1, stop);
      inWord = true;
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < command.length && command[j] !== '"') {
        if (command[j] === "\\" && j + 1 < command.length) {
          word += command[j + 1];
          j += 2;
          continue;
        }
        if (command.startsWith("$(", j)) {
          const end = closingParen(command, j + 1);
          nested.push(command.slice(j + 2, end));
          word += command.slice(j, end + 1);
          j = end + 1;
          continue;
        }
        word += command[j];
        j++;
      }
      inWord = true;
      i = j;
    } else if (command.startsWith("$(", i)) {
      const end = closingParen(command, i + 1);
      nested.push(command.slice(i + 2, end));
      word += command.slice(i, end + 1);
      inWord = true;
      i = end;
    } else if (ch === "`") {
      const end = command.indexOf("`", i + 1);
      const stop = end === -1 ? command.length : end;
      nested.push(command.slice(i + 1, stop));
      word += command.slice(i, stop + 1);
      inWord = true;
      i = stop;
    } else if (ch === "#" && !inWord) {
      const end = command.indexOf("\n", i);
      i = (end === -1 ? command.length : end) - 1;
    } else if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
      // `2>&1` and `>&2` are redirections, not command separators.
      if (ch === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) {
        word += ch;
        inWord = true;
      } else {
        endCommand();
        if ((ch === "|" || ch === "&") && command[i + 1] === ch) i++;
      }
    } else if (ch === " " || ch === "\t") {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endCommand();

  for (const inner of nested) commands.push(...split(inner));
  return commands;
}

/** The index of the `)` closing the `(` at `open`, or the end of the text. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return text.length;
}

/** The words after the program, with `-x value`/`--x value` options removed when `takesValue` names them. */
export function positionals(args: string[], takesValue: string[] = []): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("-") && arg !== "-") {
      if (takesValue.includes(arg)) i++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/** The value of an option given as `--name value`, `--name=value` or `-n value`. */
export function optionValues(args: string[], names: string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name && args[i + 1] !== undefined) values.push(args[i + 1]);
      else if (name.startsWith("--") && args[i].startsWith(name + "=")) values.push(args[i].slice(name.length + 1));
    }
  }
  return values;
}

/** Whether a `gh api` call changes something: an explicit non-GET method, or fields (which make it a POST). */
export function ghApiMutates(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const method = arg === "-X" || arg === "--method" ? args[i + 1] : arg.startsWith("--method=") ? arg.slice(9) : arg.startsWith("-X") && arg.length > 2 ? arg.slice(2) : undefined;
    if (method !== undefined) return method.toUpperCase() !== "GET";
  }
  return args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a)) || args.includes("graphql");
}
