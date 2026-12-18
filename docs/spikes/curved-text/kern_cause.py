# Predicts Fabric's per-letter offsets from the kern-attachment rule and compares with measured offsets.
# Measured values: Fabric 7.4.0 run in Chromium (web/index.html, static=1&kern=1 and the unpinned run), dumped as per-letter errors in px.
import uharfbuzz as hb
S = "."  # run from a folder holding Inter-Variable.ttf and Parisienne-Regular.ttf
def shape(file, text, px, axes, kern):
    face = hb.Face(hb.Blob.from_file_path(f"{S}/{file}")); f = hb.Font(face); f.scale = (face.upem, face.upem)
    if axes: f.set_variations(axes)
    b = hb.Buffer(); b.add_str(text); b.guess_segment_properties()
    hb.shape(f, b, {"kern": kern, "liga": False, "clig": False})
    return [p.x_advance * px / face.upem for p in b.glyph_positions]
def analyse(label, file, text, px, axes, measured):
    a0 = shape(file, text, px, axes, False); a1 = shape(file, text, px, axes, True); n = len(text)
    hb_c = [sum(a1[:i]) + a1[i] / 2 for i in range(n)]               # HarfBuzz: kern on the earlier letter
    kw = [a0[0]] + [a0[i] + (a1[i-1] - a0[i-1]) for i in range(1, n)]  # Fabric: kern on the later letter
    f_c = [sum(kw[:i]) + kw[i] / 2 for i in range(n)]
    pred = [(f_c[i] - hb_c[i]) - (f_c[0] - hb_c[0]) for i in range(n)]
    print(label)
    print("  predicted:", [round(x, 2) for x in pred])
    print("  measured: ", [round(x, 2) for x in measured])
    print("  max |predicted - measured| px:", round(max(abs(p - m) for p, m in zip(pred, measured)), 2))
analyse("Inter 400, 6 mm, 'ACME STAMP CO'", "Inter-Variable.ttf", "ACME STAMP CO", 6/25.4*300, {"opsz": 14, "wght": 400},
        [0,-0.042,-1.267,-1.262,-1.227,-1.105,1.947,1.755,-1.272,-1.275,-1.316,-1.284,-1.282])
analyse("Parisienne, 6 mm, 'ACME STAMP CO'", "Parisienne-Regular.ttf", "ACME STAMP CO", 6/25.4*300, {},
        [0,-2.613,-2.592,0.0098,0.0065,-2.949,-0.0157,3.579,0.664,-0.048,-0.031,-1.942,-1.975])
