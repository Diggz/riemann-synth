# Historical zero generator

`riemann_original_zero_generator.cpp` is the program that produced the RIEMANN dataset on 26 November 2026 (UTC). It was recovered from the original computation records and is kept **unchanged** (SHA-256 `a971cb883e3c3e8dd3fbf0ae6e674c7ef71cbd335a53e7322fdbf6aac3bd668b`). It is historical code: a double-precision numerical approximation, not a certified root-isolation implementation.

```bash
g++ -O3 -fopenmp riemann_original_zero_generator.cpp -o zeros
OMP_NUM_THREADS=8 ./zeros > zeros.txt      # stderr: "rough count 15115 last 14134.535376019 cutoff 14134.725141735"
```

On 28 November 2026, a run with g++ 13.3.0 on Linux x86-64 (2 threads) reproduced every ordinate in `data/riemann_15115_frequencies.csv` exactly. Results on other toolchains may differ in the last bits. See `docs/mathematics.md` for the method, verification and licensing.
