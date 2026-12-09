b = cyl(0.3,0.9,24,at=(0,0,0.45)) | bevel(top_rim,0.03,1) | mat("steel",color=(0.5,0.18,0.1),metallic=0.6,roughness=0.6)
r1 = pipe(0.32,0.28,0.06,at=(0,0,0.25)) | mat("band",color=(0.3,0.3,0.3),metallic=0.8,roughness=0.4)
r2 = pipe(0.32,0.28,0.06,at=(0,0,0.65)) | mat("band",color=(0.3,0.3,0.3),metallic=0.8,roughness=0.4)
