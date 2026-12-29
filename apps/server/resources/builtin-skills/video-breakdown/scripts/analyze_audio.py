import wave,json,sys
import numpy as np
src,out=sys.argv[1],sys.argv[2]
with wave.open(src,'rb') as w:
    sr=w.getframerate(); x=np.frombuffer(w.readframes(w.getnframes()),dtype='<i2').astype(float)/32768
hop=256; nfft=2048
fr=np.lib.stride_tricks.sliding_window_view(x,nfft)[::hop]
S=np.abs(np.fft.rfft(fr*np.hanning(nfft),axis=1)); f=np.fft.rfftfreq(nfft,1/sr); t=(np.arange(len(fr))*hop+nfft/2)/sr
def band(lo,hi):
    a=np.log1p(100*S[:,(f>=lo)&(f<hi)]); return np.r_[0,np.maximum(0,np.diff(a,axis=0)).mean(1)]
def energy(lo,hi): return np.sqrt((S[:,(f>=lo)&(f<hi)]**2).mean(1))
B={'kick(40-120)':band(40,120),'snare(150-2k)':band(150,2000),'hat(6k-11k)':band(6000,11000)}
def peaks(a,thr_pct=85,mind=0.09):
    idx=np.flatnonzero((a[1:-1]>a[:-2])&(a[1:-1]>=a[2:]))+1; idx=idx[a[idx]>np.percentile(a,thr_pct)]
    ch=[]
    for i in sorted(idx,key=lambda i:-a[i]):
        if all(abs(t[i]-t[j])>=mind for j in ch): ch.append(i)
    return sorted(round(float(t[i]),2) for i in ch)
res={'sr':sr,'duration':round(len(x)/sr,2)}
allf=sum(B.values())
ac=np.correlate(allf-allf.mean(),allf-allf.mean(),'full')[len(allf)-1:]; ac/=ac[0]
c=[(round(60/(i*hop/sr),1),round(float(ac[i]),3)) for i in range(int(sr/hop*60/200),min(int(sr/hop*60/60),len(ac)-1)) if ac[i]>ac[i-1] and ac[i]>=ac[i+1]]
res['tempo_candidates']=sorted(c,key=lambda p:-p[1])[:5]
for k,a in B.items(): res['onsets_'+k]=peaks(a)
rms=np.sqrt((fr**2).mean(1))
res['rms_per_half_second']=[round(float(20*np.log10(rms[(t>=s)&(t<s+.5)].mean()+1e-9)),1) for s in np.arange(0,len(x)/sr,.5) if ((t>=s)&(t<s+.5)).any()]
res['low_vs_high_energy_per_second']=[[round(float(energy(30,150)[(t>=s)&(t<s+1)].mean()),3),round(float(energy(4000,11000)[(t>=s)&(t<s+1)].mean()),3)] for s in range(int(len(x)/sr)) if ((t>=s)&(t<s+1)).any()]
json.dump(res,open(out,'w',encoding='utf-8'),ensure_ascii=False,indent=1,allow_nan=False); print(json.dumps(res,ensure_ascii=False))
