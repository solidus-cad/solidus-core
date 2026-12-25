import { describe, expect, it } from "vitest";
import { evaluate, evaluateTable, formatTableParam, parseClipboardTable, parseTableParam } from "../src/index.ts";

describe("table parameters", () => {
  it("round-trips rows, dropping empty rows and trailing cells", () => {
    const v = formatTableParam([["10", "0", "5", ""], [], ["", ""], ["d*2", "1", "2", "45"]]);
    expect(v).toBe('[["10","0","5"],["d*2","1","2","45"]]');
    expect(parseTableParam(v)).toEqual([
      ["10", "0", "5"],
      ["d*2", "1", "2", "45"],
    ]);
    expect(parseTableParam("")).toEqual([]);
    expect(parseTableParam("12")).toEqual([]);
    expect(parseTableParam("[[1, null]]")).toEqual([["1", ""]]);
  });

  it("reads spreadsheet cells, French CSV and plain CSV", () => {
    expect(parseClipboardTable("X\tY\tZ\r\n10\t0\t5,5\r\n20\t0\t5\r\n")).toEqual([
      ["10", "0", "5.5"],
      ["20", "0", "5"],
    ]);
    expect(parseClipboardTable("1,5;2;3;90\n4;5;6\n")).toEqual([
      ["1.5", "2", "3", "90"],
      ["4", "5", "6"],
    ]);
    expect(parseClipboardTable('"1",2,3\n4,5,6')).toEqual([
      ["1", "2", "3"],
      ["4", "5", "6"],
    ]);
    expect(parseClipboardTable("\n \n")).toEqual([]);
  });

  it("evaluates the cells with the parameters, empty cells as NaN, first error with its row", () => {
    const scope = new Map([["d", 7]]);
    const ok = evaluateTable('[["d*2","1"],["3",""]]', (e) => evaluate(e, scope));
    expect(ok.error).toBeUndefined();
    expect(ok.rows[0]).toEqual([14, 1]);
    expect(ok.rows[1]![0]).toBe(3);
    expect(Number.isNaN(ok.rows[1]![1])).toBe(true);
    const bad = evaluateTable('[["1"],["zz+"]]', (e) => evaluate(e, scope));
    expect(bad.error).toMatch(/^Tableau, ligne 2 : /);
  });
});
