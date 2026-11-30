# Tube Designer (FMPT)

Visual hardware placement for inflated tubes, exporting the Excel sheet that the Grasshopper definitions read.

- **Arches** workspace: catenary arch tube with panel seams, hardware from crown/foot, mirrored legs.
- **Straight tubes** workspace: horizontal tube plus **end caps** (hardware can sit on either cap).
- Export writes one sheet per tube; `FMPT straight tubes.gh` reads the straight-tube sheets (9 columns incl. `CAP`).

## Run
```
pip install openpyxl
python server.py        # http://127.0.0.1:8791
```
Optional: `set TD_WORKBOOK=C:\path\to\arch_workbook.xlsx` to open an arch workbook at start. Without it the straight workspace and a demo arch still work.

## Online demo
https://sid4744.github.io/tube-designer/ runs entirely in the browser: **Open workbook** reads arch or straight-tube Excel sheets, and **Export** downloads straight-tube sheets. Arch export (fills your Excel template) needs the local server.
