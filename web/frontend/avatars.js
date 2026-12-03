(function(){var e=[[`cercle`,`圆形`],[`galet`,`卵石`],[`squircle`,`圆角方形`],[`capsule`,`胶囊`],[`triangle`,`三角形`],[`hexagone`,`六边形`],[`nuage`,`云朵`],[`goutte`,`水滴`]].map(([e,t])=>({id:e,label:t})),t=[[`olive`,`橄榄绿`,`#7D824B`],[`sage`,`鼠尾草`,`#648468`],[`clay`,`陶土红`,`#B2634F`],[`apricot`,`杏褐色`,`#BC8053`],[`ochre`,`赭石黄`,`#A87932`],[`mist`,`雾蓝`,`#597C91`],[`violet`,`灰紫`,`#867399`],[`rose`,`豆沙粉`,`#AF7286`],[`graphite`,`石墨蓝`,`#4D5C69`],[`kraft`,`牛皮棕`,`#927057`],[`stone`,`暖石灰`,`#898B80`],[`natural`,`原色纸`,`#DED1B2`]].map(([e,t,n])=>({id:e,name:t,color:n,secondary:`#E6DDC8`,ink:`#414A3C`,paper:`#FFFBF0`})),i=(e,t)=>typeof e==`string`&&/^#[\da-f]{6}$/i.test(e)?e.toUpperCase():t;
function a(shape) {
  return e.some(item => item.id === shape) ? shape : 'cercle';
}
function o(value = {}) {
  return {
    shape: a(value.shape),
    color: i(value.color, '#7D824B'),
    secondary: i(value.secondary, '#E6DDC8'),
    ink: i(value.ink, '#414A3C'),
    paper: i(value.paper, '#FFFBF0'),
    image: typeof value.image === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value.image) ? value.image : null,
  };
}
function s(n,r=0){let i={"bot-engineer":[`squircle`,5],"bot-components":[`hexagone`,0],"bot-qa":[`nuage`,6],lumi:[`cercle`,0],"bot-lumi":[`cercle`,0],"bot-entry":[`cercle`,0],"bot-chatroom":[`capsule`,1],"bot-manager":[`hexagone`,8],"bot-memory":[`galet`,1]},a=5381;for(let e of String(n||`bot-${r}`))a=(Math.imul(a,33)^e.codePointAt(0))>>>0;let[s,c]=i[n]||[e[a%e.length].id,a%t.length];return o({shape:s,...t[c],image:null})}var c=Math.PI*2,l=(e,t=0,n=1)=>e<t?t:e>n?n:e,u=(e,t,n)=>e+(t-e)*n,d={easeOutCubic:e=>1-(1-e)**3,easeInOutCubic:e=>e<.5?4*e**3:1-(-2*e+2)**3/2,easeOutQuint:e=>1-(1-e)**5};function f(e,t,n=0){let r=e/t*c;return .55*Math.sin(r+n)+.3*Math.sin(2*r+n*1.7+1.1)+.15*Math.sin(3*r+n*2.3+2.4)}function p(e){let t=e>>>0;return()=>{t=t+1831565813>>>0;let e=Math.imul(t^t>>>15,1|t);return e=e+Math.imul(e^e>>>7,61|e)^e,((e^e>>>14)>>>0)/4294967296}}var m=e=>Math.round(e*100)/100;function h(e,t=.55,n=.62){let r=(e%360+360)%360,i=(1-Math.abs(2*n-1))*t,a=i*(1-Math.abs(r/60%2-1)),o=n-i/2,[s,c,l]=r<60?[i,a,0]:r<120?[a,i,0]:r<180?[0,i,a]:r<240?[0,a,i]:r<300?[a,0,i]:[i,0,a],u=e=>Math.round((e+o)*255).toString(16).padStart(2,`0`);return`#${u(s)}${u(c)}${u(l)}`}function g(e,t,n,r,i=1){let a=e.phase+t*e.speed*c,o=Math.cos(e.tilt),s=Math.sin(e.tilt),l=Math.sqrt(Math.max(0,1-e.k*e.k)),u=e.sweep*c,d=``,f=``,p=null;for(let t=0;t<=64;t++){let r=a+t/64*u,i=Math.cos(r),c=Math.sin(r),h=e.a*(i*o+c*-s*e.k)+e.cx,g=e.a*(i*s+c*o*e.k)+e.cy,_=e.a*c*l<0,v=m(h*n),y=m(g*n),b=_===p?`L`:`M`;_?f+=`${b}${v} ${y}`:d+=`${b}${v} ${y}`,p=_}let g=Math.cos(e.tilt)*e.a*n,_=Math.sin(e.tilt)*e.a*n;return{id:r,front:d,back:f,width:e.width*n,opacity:i,grad:{x1:m(e.cx*n-g),y1:m(e.cy*n-_),x2:m(e.cx*n+g),y2:m(e.cy*n+_),stops:[h(e.hue),h(e.hue+e.hueSpan*.5),h(e.hue+e.hueSpan)]}}}var _=p(659918),v=Array.from({length:6},(e,t)=>({a:1.3+_()*.1,k:.05+_()*.4,tilt:t/6*Math.PI+_()*.5,speed:3+_()*.7,phase:_()*c,sweep:.6+_()*.25,hue:t*360/6+_()*30,hueSpan:60+_()*60,width:.05+_()*.012,cx:0,cy:.1})),y=Array.from({length:4},(e,t)=>({a:.78+t*.2,k:.05+t*.02,tilt:-.62+t*.05,speed:.3,phase:.06*t,sweep:.4,hue:95+t*62,hueSpan:100,width:.05,cx:0,cy:-.12})),b=[-.557,-.013,.532],x=.165,S=1.25,ee=p(48879),te=Array.from({length:5},(e,t)=>({birth:t*.2,angle:ee()*c,rho:.58+ee()*.18}));function ne(e,t){let n=[];for(let r of te){let i=e-r.birth;if(i<0||i>.62)continue;let a=r.rho*.75**(i*10),o=r.angle+i*100*Math.PI/180;n.push({x:Math.cos(o)*a*t,y:Math.sin(o)*a*t,r:(.04+.028*l(i/.55))*t,depth:l(1-a/.8),opacity:l(i/.06)*l((.62-i)/.08)})}return n}var re=p(49383),C=Array.from({length:4},(e,t)=>{let n=t-1.5;return{a:.85*(1+n*.03),k:.15/.85*(1+n*.16),tilt:34*Math.PI/180+n*.035,speed:210/360,phase:-t*.045+re()*.012,sweep:.34,hue:t*85+re()*20,hueSpan:80,width:.095,cx:0,cy:0}}),w=.129,T=1.003,ie=.15,ae=1.14,oe=.054,se=15.46,E=.186,D=.412,O={yaw:28.49,pitch:28.62,roll:-13},k=e=>e*Math.PI/180;function A(e,t,n){let r=Math.cos(n),i=Math.sin(n);return[[e[0]*r+t[0]*i,e[1]*r+t[1]*i,e[2]*r+t[2]*i],[t[0]*r-e[0]*i,t[1]*r-e[1]*i,t[2]*r-e[2]*i]]}function ce(e,t,n=se){let r=[0,0,1],i=[1,0,0],a=[0,1,0];[r,i]=A(r,i,k(e.yaw)),[a,r]=A(a,r,k(e.pitch)),[i,a]=A(i,a,k(e.roll));let o=e=>{let[o,s]=A(r,i,k(n*e));return{x:o[0]*t,y:o[1]*t,a:s[0],b:s[1],c:a[0],d:a[1],depth:o[2]}};return[o(-1),o(1)]}var le=p(24301),ue=(()=>{let e=[],t=1.4;for(;t<900;)e.push(t),t+=1.9+le()*2.7,le()<.18&&(e.push(t),t+=.24);return e})(),de=.18;function fe(e){for(let t=0;t<ue.length;t++){let n=ue[t];if(e<n)break;let r=(e-n)/de;if(r>=0&&r<=1)return r<.45?1-r/.45:(r-.45)/.55}return 1}function pe(e,t={}){let{wander:n=1,blink:r=!0,float:i=!0}=t;return{dYaw:(f(e,11.3,.4)*5.5+f(e,3.7,2.1)*1.6)*n,dPitch:(f(e,9.1,1.3)*4.2+f(e,4.3,.7)*1.3)*n,dRoll:f(e,13.7,3.2)*2.2*n,lid:r?fe(e):1,driftX:i?f(e,7.9,1.9)*.006:0,driftY:i?f(e,5.3,.3)*.007:0,breath:i?1+Math.sin(e/3.4*Math.PI*2)*.005:1}}function me(e){return .06+.94*l(e)}var j=(e,t,n=0,r=1)=>({w:e,h:t,tilt:n,open:r}),M=(e,t,n=0,r=1)=>[j(e,t,n,r),j(e,t,-n,r)],he=[{id:`neutre`,gaze:{...O},split:se,eyes:[j(E,D),j(E,D)]},{id:`attentif`,gaze:{yaw:4,pitch:5,roll:-4},split:16,eyes:M(.21,.44)},{id:`surpris`,gaze:{yaw:3,pitch:-3,roll:0},split:19,eyes:M(.45,.47)},{id:`excite`,gaze:{yaw:6,pitch:-14,roll:0},split:19.5,eyes:M(.4,.56,-10)},{id:`heureux`,gaze:{yaw:5,pitch:9,roll:0},split:17,eyes:M(.27,.17,14)},{id:`hilare`,gaze:{yaw:4,pitch:14,roll:0},split:18,eyes:M(.34,.13,20)},{id:`colere`,gaze:{yaw:3,pitch:7,roll:0},split:17,eyes:M(.34,.15,30)},{id:`triste`,gaze:{yaw:3,pitch:-13,roll:0},split:16,eyes:M(.22,.4,-28)},{id:`effraye`,gaze:{yaw:2,pitch:-20,roll:0},split:20.5,eyes:M(.4,.6)},{id:`mefiant`,gaze:{yaw:12,pitch:6,roll:-6},split:16,eyes:[j(.21,.4),j(.22,.15)]},{id:`confus`,gaze:{yaw:-14,pitch:3,roll:8},split:16.5,eyes:[j(.2,.44,-18),j(.28,.17,14)]},{id:`curieux`,gaze:{yaw:16,pitch:-9,roll:-15},split:16.5,eyes:[j(.24,.46,-8),j(.2,.38,-8)]},{id:`fier`,gaze:{yaw:5,pitch:17,roll:0},split:17,eyes:M(.3,.15,18)},{id:`timide`,gaze:{yaw:-19,pitch:-14,roll:-7},split:14,eyes:M(.17,.3)},{id:`blase`,gaze:{yaw:-22,pitch:2,roll:0},split:16,eyes:M(.3,.12)},{id:`somnolent`,gaze:{yaw:6,pitch:-9,roll:-3},split:16,eyes:M(.2,.42,0,.42)}],ge=new Map(he.map(e=>[e.id,e])),_e=(e,t,n)=>({w:u(e.w,t.w,n),h:u(e.h,t.h,n),tilt:u(e.tilt??0,t.tilt??0,n),open:u(e.open,t.open,n)});function ve(e,t,n){return{id:t.id,gaze:{yaw:u(e.gaze.yaw,t.gaze.yaw,n),pitch:u(e.gaze.pitch,t.gaze.pitch,n),roll:u(e.gaze.roll,t.gaze.roll,n)},split:u(e.split,t.split,n),eyes:[_e(e.eyes[0],t.eyes[0],n),_e(e.eyes[1],t.eyes[1],n)]}}var ye={egg:[.8369,.8424,.8497,.8585,.8674,.8775,.8878,.8983,.9089,.9185,.9288,.9374,.9445,.9504,.9543,.9559,.9555,.9519,.9466,.9389,.9302,.9193,.9085,.8969,.8852,.8734,.8625,.8513,.8411,.8325,.8243,.8179,.8137,.8112,.8102,.8128,.8178,.8262,.8374,.8518,.8702,.8922,.9169,.9446,.9741,1.0023,1.0267,1.0433,1.0481,1.0393,1.0216,.997,.9697,.9418,.9169,.8949,.876,.8604,.849,.8394,.8337,.8314,.8305,.8326],hexagon:[.921,.9282,.9441,.9706,.9984,1.0059,.9896,.9562,.929,.9124,.9047,.9058,.9157,.9349,.9642,.9873,.9882,.9665,.9336,.9105,.8968,.8918,.8955,.908,.9293,.9611,.982,.9812,.959,.9282,.9089,.8978,.8964,.9026,.9189,.9439,.9778,.999,.9964,.9713,.9439,.9274,.9196,.9206,.9308,.9502,.9799,1.0121,1.0226,1.0071,.9752,.951,.9366,.9316,.9351,.9485,.9711,1.0026,1.0213,1.0155,.9863,.9547,.9347,.9232],triangle:[.7819,.8211,.8747,.944,1.0223,1.096,1.1401,1.134,1.0808,1.0047,.9265,.8603,.8104,.773,.745,.7273,.7151,.7118,.7148,.7245,.7427,.768,.8037,.8518,.9148,.9876,1.0583,1.1073,1.1109,1.0667,.994,.9164,.8482,.7948,.7555,.7261,.7056,.6925,.6859,.6869,.6938,.7084,.7305,.7615,.804,.8595,.9311,1.0092,1.0791,1.1171,1.1054,1.0501,.9779,.905,.845,.799,.7656,.7413,.7258,.716,.7146,.7204,.733,.7528]},be=Array.from({length:64},(e,t)=>t/64*c),N=be.map(Math.cos),P=be.map(Math.sin);function xe(e,t={}){return{radii:[...ye[e]],rot:0,cx:0,cy:0,sx:1,sy:1,...t}}function F(e,t={}){return{radii:Array(64).fill(e),rot:0,cx:0,cy:0,sx:1,sy:1,...t}}function Se(e,t,n,r){let i=r??{radii:Array(64),rot:0,cx:0,cy:0,sx:1,sy:1};for(let r=0;r<64;r++)i.radii[r]=u(e.radii[r]??1,t.radii[r]??1,n);let a=t.rot-e.rot;for(;a>Math.PI;)a-=c;for(;a<-Math.PI;)a+=c;return i.rot=e.rot+a*n,i.cx=u(e.cx,t.cx,n),i.cy=u(e.cy,t.cy,n),i.sx=u(e.sx,t.sx,n),i.sy=u(e.sy,t.sy,n),i}function I(e,t,n=[]){let r=Math.cos(e.rot),i=Math.sin(e.rot);for(let a=0;a<64;a++){let o=e.radii[a]??1,s=o*(N[a]??0),c=o*(P[a]??0),l=s*r-c*i,u=s*i+c*r,d=n[a]??{x:0,y:0};d.x=(l*e.sx+e.cx)*t,d.y=(u*e.sy+e.cy)*t,n[a]=d}return n.length=64,n}function Ce(e,t=1/6){let n=e.length;if(n<3)return``;let r=e[0],i=`M${m(r.x)} ${m(r.y)}`;for(let r=0;r<n;r++){let a=e[(r-1+n)%n],o=e[r],s=e[(r+1)%n],c=e[(r+2)%n],l=o.x+(s.x-a.x)*t,u=o.y+(s.y-a.y)*t,d=s.x-(c.x-o.x)*t,f=s.y-(c.y-o.y)*t;i+=`C${m(l)} ${m(u)} ${m(d)} ${m(f)} ${m(s.x)} ${m(s.y)}`}return`${i}Z`}function L(e,t,n){let r=Array(64).fill(0),i=e.length;for(let a=0;a<64;a++){let o=N[a]??0,s=P[a]??0,c=0;for(let r=0;r<i;r++){let a=e[r],l=e[(r+1)%i],u=l.x-a.x,d=l.y-a.y,f=o*d-s*u;if(Math.abs(f)<1e-9)continue;let p=a.x-t,m=a.y-n,h=(p*d-m*u)/f,g=(p*s-m*o)/f;h>c&&g>=0&&g<=1&&(c=h)}r[a]=c}return r}function R(e,t,n,r,i,a,o=96){let s=r-e,l=i-t,u=Math.hypot(s,l)||1e-6,d=Math.atan2(l,s),f=Math.acos(Math.max(-1,Math.min(1,(n-a)/u))),p=[];for(let r=0;r<=o/2;r++){let i=d+f+(c-2*f)*r/(o/2);p.push({x:e+Math.cos(i)*n,y:t+Math.sin(i)*n})}for(let e=0;e<=o/2;e++){let t=d-f+2*f*e/(o/2);p.push({x:r+Math.cos(t)*a,y:i+Math.sin(t)*a})}return p}function we(e,t){let n=e.length,r=(t/c%1+1)%1*n,i=Math.floor(r);return u(e[i%n]??1,e[(i+1)%n]??1,r-i)}function Te(e,t=1,n=1){return be.map((r,i)=>(Math.abs((N[i]??0)/t)**e+Math.abs((P[i]??0)/n)**e)**(-1/e))}function Ee(e){let t=Array(64).fill(0);for(let n=0;n<64;n++){let r=N[n]??0,i=P[n]??0,a=0;for(let t of e){let e=r*t.x+i*t.y,n=e*e-(t.x*t.x+t.y*t.y-t.r*t.r);if(n<0)continue;let o=e+Math.sqrt(n);o>a&&(a=o)}t[n]=a}return t}function De(e,t,n=10){let r=e.length,i=[],a=(e,t)=>{let n=t.x-e.x,r=t.y-e.y,i=Math.hypot(n,r)||1;return Math.atan2(-n/i,r/i)};for(let o=0;o<r;o++){let s=e[(o-1+r)%r],l=e[o],u=e[(o+1)%r],d=a(s,l),f=a(l,u)-d;for(;f>Math.PI;)f-=c;for(;f<-Math.PI;)f+=c;for(let e=0;e<=n;e++){let r=d+f*e/n;i.push({x:l.x+Math.cos(r)*t,y:l.y+Math.sin(r)*t})}}return i}function Oe(e,t,n,r=0){let i=r*Math.PI/180;return L(De(Array.from({length:e},(r,a)=>{let o=i+a/e*c;return{x:Math.cos(o)*(t-n),y:Math.sin(o)*(t-n)}}),n),0,0)}function ke(e,t=1){if(e.length<3)return``;let n=``;for(let r=0;r<e.length;r++){let i=e[r];n+=`${r===0?`M`:`L`}${m(i.x*t)} ${m(i.y*t)}`}return`${n}Z`}function Ae(e,t){let n=Math.max(e,.01)/2,r=Math.max(t,.01)/2,i=Math.min(n,r);return`M${m(-n)} ${m(-r+i)}A${m(i)} ${m(i)} 0 0 1 ${m(-n+i)} ${m(-r)}L${m(n-i)} ${m(-r)}A${m(i)} ${m(i)} 0 0 1 ${m(n)} ${m(-r+i)}L${m(n)} ${m(r-i)}A${m(i)} ${m(i)} 0 0 1 ${m(n-i)} ${m(r)}L${m(-n+i)} ${m(r)}A${m(i)} ${m(i)} 0 0 1 ${m(-n)} ${m(r-i)}Z`}function z(e,t=1){let n=Math.max(...e);if(n<=0)return e;let r=t/n;return e.map(e=>e*r)}var je=z(Array.from({length:64},(e,t)=>t/64*Math.PI*2).map(e=>1+.075*Math.cos(2*e+.5)+.035*Math.cos(3*e+2.1)),1.02),Me=z(Ee([{x:-.44,y:.2,r:.54},{x:.46,y:.2,r:.5},{x:.02,y:.3,r:.6},{x:-.24,y:-.3,r:.48},{x:.3,y:-.24,r:.44}]),1.02),Ne=z(L(R(0,.28,.66,0,-.96,.05),0,0),1.04),Pe=L(R(-.42,0,.62,.42,0,.62),0,0),Fe=[{id:`cercle`,radii:Array(64).fill(1)},{id:`galet`,radii:je},{id:`squircle`,radii:z(Te(4.2),1.15)},{id:`capsule`,radii:Pe},{id:`triangle`,radii:Oe(3,1.12,.34,-90)},{id:`hexagone`,radii:Oe(6,1.04,.26,0)},{id:`nuage`,radii:Me},{id:`goutte`,radii:Ne}],Ie=new Map(Fe.map(e=>[e.id,e]));new Map([{id:`encre`,hex:`#4D5C69`},{id:`brun`,hex:`#927057`},{id:`rouge`,hex:`#B2634F`},{id:`orange`,hex:`#BC8053`},{id:`ambre`,hex:`#A87932`},{id:`vert`,hex:`#7D824B`},{id:`turquoise`,hex:`#648468`},{id:`bleu`,hex:`#597C91`},{id:`violet`,hex:`#867399`},{id:`rose`,hex:`#AF7286`},{id:`gris`,hex:`#898B80`},{id:`creme`,hex:`#DED1B2`}].map(e=>[e.id,e]));var B=(e,t)=>[{w:e,h:t,open:1},{w:e,h:t,open:1}];function V(e={}){return{sil:F(1),offX:0,offY:0,gaze:{...O},split:se,eyes:B(E,D),eyeAlpha:1,bodyAlpha:1,dots:[],arcs:[],notif:null,dotsBehind:!1,...e}}var Le=-.1875,Re=L(R(0,-.505,.132,0,.13,.075),0,Le),ze=L(R(0,-.2535,.1345,0,.2535,.1345),0,0),Be=(e={})=>({radii:[...Re],rot:0,cx:0,cy:Le,sx:1,sy:1,...e}),Ve=(e={})=>({radii:[...ze],rot:0,cx:0,cy:0,sx:1,sy:1,...e}),He=ke(R(0,0,.118,0,.172,.012)),Ue=.213;function We(e){return xe(`triangle`,{rot:e,cx:-.213*Math.sin(e),cy:Ue*Math.cos(e)})}function Ge(e,t){let n=((e-t*.5)/1.5%1+1)%1;return l((n<.5?.5-.5*Math.cos(n*c):0)*2)}var Ke=[{id:`idle`,duration:2.4,morph:.45,blinkIn:!1,baseFace:!0,baseBody:!0,pose:()=>V()},{id:`thinking`,duration:2.6,morph:.4,baseFace:!1,baseBody:!1,blinkIn:!0,pose:e=>{let t=Ge(e,1),n=.3+.7*d.easeOutCubic(l(e/.3));return V({sil:F(x*(1+(S-1)*t),{cx:b[1]}),eyeAlpha:0,dots:[0,2].map(t=>{let r=Ge(e,t);return{x:b[t]*n,y:0,r:x*(1+(S-1)*r),opacity:.55+.45*r}})})}},{id:`wink`,duration:1.6,morph:.3,blinkIn:!0,baseFace:!1,baseBody:!0,pose:()=>V({gaze:{yaw:-5.37,pitch:4.55,roll:6.7},split:16.25,eyes:[{w:.236,h:.464,open:1},{w:.447,h:.089,open:1}]})},{id:`wide`,duration:1.8,morph:.55,blinkIn:!0,baseFace:!1,baseBody:!0,pose:()=>V({gaze:{yaw:6.92,pitch:-21.96,roll:11.6},split:18.43,eyes:B(.356,.875)})},{id:`alert`,duration:2.4,minDuration:2,morph:.45,baseFace:!1,baseBody:!1,blinkIn:!1,pose:e=>{let t=l(e/1.5),n=d.easeInOutCubic(t)*.82-.087,r=e>1.6?l((e-1.6)/.4):0,i=n*(1-r)+.1*r,a=Math.sin(e*2.5*c)*.005,o=17.7*Math.PI/180;return V({sil:Ve({rot:o,cx:i,cy:-.325-a}),eyeAlpha:0,dots:[{x:i-Math.sin(o)*.58,y:-.325+Math.cos(o)*.58+a*2.8,r:.118,d:He,rot:o*180/Math.PI,opacity:1}]})}},{id:`notify`,duration:2.2,morph:.5,blinkIn:!0,baseFace:!1,baseBody:!0,pose:e=>{let t=l(e/.45),n=1+(ae-1)*Math.sin(t*Math.PI)*(1-t*.35),r=ie*(t<1?n:1),i=-42*Math.PI/180;return V({gaze:{yaw:-21.94,pitch:-5.82,roll:-12.2},split:18.89,eyes:B(.505,.498),notif:{x:Math.cos(i)*T,y:Math.sin(i)*T,r,notch:r+oe}})}},{id:`exclaim`,duration:2,morph:.45,baseFace:!1,baseBody:!1,blinkIn:!1,pose:()=>V({sil:Be(),eyeAlpha:0,dots:[{x:-.012,y:.526,r:.113,opacity:1}]})},{id:`sleep`,duration:2.4,morph:.5,baseFace:!1,baseBody:!1,blinkIn:!1,pose:e=>V({sil:F(.1585,{cy:.11+Math.sin(c/.6*e)*.19}),eyeAlpha:0})},{id:`egg`,duration:1.8,morph:.4,baseFace:!1,baseBody:!1,blinkIn:!0,pose:()=>V({sil:xe(`egg`),gaze:{yaw:19.97,pitch:26.01,roll:-17.1},split:11.07,eyes:B(.164,.385)})},{id:`hexagon`,duration:1.6,morph:.4,baseFace:!1,baseBody:!1,blinkIn:!0,pose:()=>V({sil:xe(`hexagon`),gaze:{yaw:23.11,pitch:24.42,roll:-13.3},split:13.37,eyes:B(.177,.411)})},{id:`play`,duration:2,morph:.5,baseFace:!1,baseBody:!1,blinkIn:!0,pose:e=>{let t=l(e/.35)*l((2.2-e)/.5);return V({sil:We(0),gaze:{yaw:12,pitch:-8,roll:-6},split:15,eyes:B(.18,.34),arcs:y.map((n,r)=>({id:`sw${r}`,seed:{...n,cx:.45-e*.42},t:e,opacity:t}))})}},{id:`orbit`,duration:3.4,minDuration:2.5,morph:.6,baseFace:!1,baseBody:!1,blinkIn:!1,pose:e=>{let t=d.easeInOutCubic(l(e/.35)),n=-c*1.25*e*t,r=d.easeInOutCubic(l((e-1.6)/.9)),i=We(n),a=F(1,{rot:n}),o={radii:i.radii.map((e,t)=>e+(a.radii[t]-e)*r),rot:n,cx:i.cx*(1-r),cy:i.cy*(1-r),sx:1,sy:1},s=l(e/.8)*l((3.6-e)/.9);return V({sil:o,gaze:{yaw:O.yaw+Math.sin(e*6.5)*65*(1-r),pitch:-4+r*32,roll:-13},eyes:B(.18,.34+r*.07),arcs:v.map((t,n)=>({id:`rg${n}`,seed:t,t:e,opacity:s*l((e-n*.13)/.3)}))})}},{id:`swirl`,duration:1.3,minDuration:1.3,morph:.3,baseFace:!0,baseBody:!0,blinkIn:!0,pose:e=>V({arcs:v.slice(0,3).map((t,n)=>({id:`sw${n}`,seed:t,t:e,opacity:l((e-n*.06)/.14)*l((1.22-e)/.34)}))})},{id:`burst`,duration:2.6,minDuration:2.4,morph:.4,baseFace:!1,baseBody:!1,blinkIn:!1,pose:e=>{let t=1-.834*d.easeOutQuint(l(e/.7)),n=d.easeOutQuint(l((e-1.7)/.7));return V({sil:F(t+(1-t)*n),eyeAlpha:l((e-1.85)/.4),dots:ne(e,1),dotsBehind:!0})}},{id:`comet`,duration:2.4,minDuration:2.4,morph:.45,baseFace:!1,baseBody:!1,blinkIn:!1,pose:e=>{let t=1-(1-w)*d.easeOutQuint(l(e/.55)),n=d.easeOutQuint(l((e-1.85)/.6)),r=l((e-.15)/.25)*l((1.95-e)/.3);return V({sil:F(t+(1-t)*n,{cy:Math.sin(l(e/1.7)*Math.PI)*.035}),eyeAlpha:l((e-2)/.35),arcs:C.map((t,n)=>({id:`cm${n}`,seed:t,t:e,opacity:r}))})}},{id:`work`,duration:7.2,morph:.34,baseFace:!1,baseBody:!0,blinkIn:!0,samples:[0,.95,1.95,3.1,4.2,5.25,6.25],pose:e=>{let D=7.2,t=(e%D+D)%D,B=[{t:0,yaw:-25,pitch:14,roll:-9,split:16.5,lw:.215,lh:.44,lt:-4,rw:.195,rh:.39,rt:-4,rot:-.075,ox:-.032,oy:-.024,sx:.985,sy:1.02},{t:1.05,yaw:27,pitch:9,roll:7,split:17,lw:.21,lh:.45,lt:3,rw:.22,rh:.46,rt:3,rot:.075,ox:.036,oy:-.015,sx:1.015,sy:.99},{t:2.1,yaw:18,pitch:-18,roll:4,split:15.8,lw:.225,lh:.34,lt:5,rw:.225,rh:.34,rt:-5,rot:.045,ox:.022,oy:.038,sx:1.032,sy:.968,nod:1},{t:3.3,yaw:-22,pitch:-15,roll:-7,split:16,lw:.21,lh:.39,lt:-5,rw:.21,rh:.39,rt:5,rot:-.065,ox:-.03,oy:.028,sx:1.02,sy:.98,blink:1},{t:4.35,yaw:3,pitch:22,roll:-4,split:18,lw:.24,lh:.48,lt:0,rw:.24,rh:.48,rt:0,rot:-.025,ox:0,oy:-.042,sx:.972,sy:1.035},{t:5.35,yaw:-27,pitch:-2,roll:-6,split:16.2,lw:.2,lh:.43,lt:0,rw:.215,rh:.45,rt:0,rot:-.06,ox:-.034,oy:0,sx:.99,sy:1.01},{t:6.25,yaw:20,pitch:-8,roll:6,split:16.6,lw:.215,lh:.41,lt:6,rw:.215,rh:.41,rt:-6,rot:.055,ox:.024,oy:.02,sx:1.018,sy:.984,blink:1}],idx=B.length-1;for(let i=0;i<B.length;i++)if(t>=B[i].t)idx=i;let cur=B[idx],prev=B[(idx-1+B.length)%B.length],lt=t-cur.t,eg=d.easeOutCubic(l(lt/.26)),eb=d.easeInOutCubic(l(lt/.44)),hold=l((lt-.24)/.35),microY=Math.sin(t*5.4)*2.1*hold,microP=Math.cos(t*4.1)*1.4*hold,nod=cur.nod?Math.sin(l((lt-.25)/.85)*c*2)*hold:0,open=1;if(cur.blink&&lt>=.03&&lt<=.19){let bp=(lt-.03)/.16;open=.08+.92*Math.abs(bp*2-1);}let rot=u(prev.rot,cur.rot,eb)+Math.sin(t*2.9)*.014*hold,ox=u(prev.ox,cur.ox,eb),oy=u(prev.oy,cur.oy,eb)+Math.sin(t*3.8)*.01*hold+nod*.014,sx=u(prev.sx,cur.sx,eb)+nod*.014,sy=u(prev.sy,cur.sy,eb)-nod*.014;return V({sil:F(1,{rot,sx,sy}),offX:ox,offY:oy,gaze:{yaw:u(prev.yaw,cur.yaw,eg)+microY,pitch:u(prev.pitch,cur.pitch,eg)+microP-nod*3.2,roll:u(prev.roll,cur.roll,eb)},split:u(prev.split,cur.split,eg),eyes:[{w:u(prev.lw,cur.lw,eg),h:u(prev.lh,cur.lh,eg),tilt:u(prev.lt,cur.lt,eg),open},{w:u(prev.rw,cur.rw,eg),h:u(prev.rh,cur.rh,eg),tilt:u(prev.rt,cur.rt,eg),open}]})}}],H=new Map(Ke.map(e=>[e.id,e])),U=100,qe=7.1,Je=5.5,Ye=.006,Xe=.007;function Ze(e,t,n){let r=[],i=ce(e.gaze,U,e.split);for(let a=0;a<2;a++){let o=i[a];if(o.depth<=.02)continue;let s=e.eyes[a],c=(s.tilt??0)*Math.PI/180,l=Math.cos(c),u=Math.sin(c),d=o.a*l+o.c*u,f=o.b*l+o.d*u,p=-o.a*u+o.c*l,m=-o.b*u+o.d*l,h=Math.max(s.w*U,.01)/2,g=Math.max(s.h*U,.01)/2,_=Math.min(h,g),v=g>h,y=v?g-_:h-_,b=we(n,Math.atan2(o.y,o.x)-t.rot);r.push({x:o.x*b,y:o.y*b,ax:(v?p:d)*y,ay:(v?m:f)*y,r:_,m:[d,f,p,m]})}return r}function Qe(e,t,n,r,i){let a=r-t,o=i-n,s=a*a+o*o,c=1/0,l=0,u=0;for(let r=0;r<e.length;r++){let i=e[r],d=s>0?((i.x-t)*a+(i.y-n)*o)/s:0;d=d<0?0:d>1?1:d;let f=t+d*a-i.x,p=n+d*o-i.y,m=f*f+p*p;m<c&&(c=m,l=f,u=p)}let d=Math.sqrt(c);return{d,ux:d>1e-9?l/d:0,uy:d>1e-9?u/d:0}}var $e=Math.hypot(Ye,Xe)*U;function et(e,t,n,r){let i=1/0,a=0,o=0;for(let s of t){let t=s.x+n,c=s.y+r,l=Qe(e,t-s.ax,c-s.ay,t+s.ax,c+s.ay),[u,d,f,p]=s.m,m=s.r*Math.hypot(u*l.ux+d*l.uy,f*l.ux+p*l.uy)+$e;l.d-m<i&&(i=l.d-m,a=l.ux,o=l.uy)}return{marge:i,ux:a,uy:o}}var tt=12,nt=8;function rt(e){if(!e.length)return{x:0,y:0};let t=(t,n)=>{let r=1/0;for(let i of e)r=Math.min(r,et(i.contour,i.empreintes,t,n).marge);return r},n=1/0;for(let t of e)n=Math.min(n,et(t.calContour,t.reference,0,0).marge);let r=0,i=0,a=e[0].empreintes;for(let e of a)r-=e.x/a.length,i-=e.y/a.length;let o=Math.max(.35*U,Math.hypot(r,i)*1.25);n=Math.min(n,t(r,i));let s=t(0,0);if(s>=n&&s>=0)return{x:0,y:0};let c=Math.max(n,0),l=0,u=0,d=1/0,f=0,p=0,m=s;for(let e=0;e<tt;e++){let n=e/tt*Math.PI*2,r=Math.cos(n),i=Math.sin(n);if(t(r*o,i*o)<c){for(let e of[.3,.6,1]){let n=t(r*o*e,i*o*e);n>m&&(m=n,f=r*o*e,p=i*o*e)}continue}let a=0,s=o;for(let e=0;e<nt;e++){let e=(a+s)/2;t(r*e,i*e)>=c?s=e:a=e}s<d&&(d=s,l=r*s,u=i*s)}let h=d===1/0?f:l,g=d===1/0?p:u;return{x:+(h/U).toFixed(6),y:+(g/U).toFixed(6)}}function it(e,t,n){return e.baseFace&&n?{gaze:n.gaze,split:n.split,eyes:n.eyes}:{gaze:t.gaze,split:t.split,eyes:t.eyes}}function at(e){if(e.samples)return e.samples;let t=e=>JSON.stringify([e.gaze,e.split,e.eyes,e.sil.rot,e.sil.cx,e.sil.cy,e.sil.sx,e.sil.sy]);return t(e.pose(0))===t(e.pose(e.duration))?[0]:Array.from({length:3},(t,n)=>n/2*e.duration)}function ot(e,t,n){let r=[];for(let i of at(e)){let a=e.pose(i),o=I({...a.sil,radii:t},U),s=I(a.sil,U),c=it(e,a,n),l=[];for(let e of[-7.1,qe])for(let t of[-5.5,Je])l.push({...c,gaze:{yaw:c.gaze.yaw+e,pitch:c.gaze.pitch+t,roll:c.gaze.roll}});for(let e of l)r.push({empreintes:Ze(e,a.sil,t),reference:Ze(e,a.sil,a.sil.radii),contour:o,calContour:s})}return rt(r)}var st={x:0,y:0},ct=(e,t)=>`${e}|${t??``}`;function lt(){return new Map(Fe.map(e=>{let t=new Map;for(let n of Ke){if(!n.baseBody)continue;let r=n.baseFace?[null,...he]:[null];for(let i of r)t.set(ct(n.id,i?.id??null),ot(n,e.radii,i))}return[e.radii,t]}))}var ut=lt();function dt(e,t,n){if(!e)return st;let r=ut.get(e);return r?r.get(ct(t,n))??r.get(ct(t,null))??st:st}var ft={yaw:0,pitch:0,mix:0,spin:0,wander:1},pt=(e,t,n)=>({yaw:u(e.yaw,t.yaw,n),pitch:u(e.pitch,t.pitch,n),mix:u(e.mix,t.mix,n),spin:u(e.spin,t.spin,n),wander:u(e.wander,t.wander,n)}),mt=(e,t,n)=>({w:u(e.w,t.w,n),h:u(e.h,t.h,n),open:u(e.open,t.open,n),tilt:u(e.tilt??0,t.tilt??0,n)});function ht(e,t,n){let r=1-n;return{sil:Se(e.sil,t.sil,n),offX:u(e.offX,t.offX,n),offY:u(e.offY,t.offY,n),gaze:{yaw:u(e.gaze.yaw,t.gaze.yaw,n),pitch:u(e.gaze.pitch,t.gaze.pitch,n),roll:u(e.gaze.roll,t.gaze.roll,n)},split:u(e.split,t.split,n),eyes:[mt(e.eyes[0],t.eyes[0],n),mt(e.eyes[1],t.eyes[1],n)],eyeAlpha:u(e.eyeAlpha,t.eyeAlpha,n),bodyAlpha:u(e.bodyAlpha,t.bodyAlpha,n),dots:[...e.dots.map(e=>({...e,opacity:e.opacity*r})),...t.dots.map(e=>({...e,opacity:e.opacity*n}))],arcs:[...e.arcs.map(e=>({...e,id:`a${e.id}`,opacity:e.opacity*r})),...t.arcs.map(e=>({...e,id:`b${e.id}`,opacity:e.opacity*n}))],notif:n<.5?e.notif:t.notif,dotsBehind:n<.5?e.dotsBehind:t.dotsBehind}}var WORK_SCHEDULE=Object.freeze({rollPeriod:7.2,gestureChance:.6,morph:.34,gestures:Object.freeze([`wink`,`wide`,`notify`,`thinking`,`swirl`,`orbit`,`burst`]),completion:Object.freeze({clip:`wink`,morph:.3,duration:1.6}),fps:20});var gt=class e{scale;cur;prev=null;departFige=null;tCur=0;tPrev=0;posePhase=0;previousPosePhase=0;curMorph=null;lastClock=null;blinkAt=-10;pts=[];shape=null;shapePrev=null;shapeAt=-10;expr=null;exprPrev=null;exprAt=-10;look=ft;lookPrev=ft;lookAt=-10;lookMorph=.24;static SHAPE_MORPH=.45;static LOOK_MORPH=.24;constructor(e=100,t=`idle`,n=null,r=null){this.scale=e,this.cur=t,this.shape=n,this.expr=r}setExpression(e,t=0){e!==this.expr&&(this.exprPrev=this.expr,this.expr=e,this.exprAt=t)}exprAtTime(t){let n=this.expr,r=this.exprPrev;if(!n||!r)return n;let i=(t-this.exprAt)/e.SHAPE_MORPH;return i>=1?n:ve(r,n,d.easeOutQuint(l(i)))}setShape(e,t=0){e!==this.shape&&(this.shapePrev=this.shape,this.shape=e,this.shapeAt=t)}shapeAtTime(t){let n=this.shape,r=this.shapePrev;if(!n||!r)return n;let i=(t-this.shapeAt)/e.SHAPE_MORPH;if(i>=1)return n;let a=d.easeOutQuint(l(i));return n.map((e,t)=>u(r[t]??e,e,a))}setLook(t,n,r=e.LOOK_MORPH){(!t||Number.isFinite(t.yaw+t.pitch+t.mix+t.spin+t.wander))&&(this.lookPrev=this.lookAtTime(n),this.look=t??ft,this.lookAt=n,this.lookMorph=r)}holdLook(e){this.setLook(this.lookAtTime(e),e)}lookAtTime(e){let t=(e-this.lookAt)/this.lookMorph;return t>=1?this.look:pt(this.lookPrev,this.look,d.easeOutQuint(l(t)))}posed(e,t,n,r){let i=e.pose(t);return e.baseBody&&n&&(i={...i,sil:{...i.sil,radii:n}}),e.baseFace&&r&&(i={...i,gaze:r.gaze,split:r.split,eyes:r.eyes}),i}decalageAtTime(t,n){let r=(e,n,r,i)=>{if(r===i)return i;let a=(t-e)/n;if(a>=1)return i;let o=d.easeOutQuint(l(a));return{x:u(r.x,i.x,o),y:u(r.y,i.y,o)}},i=t=>r(this.exprAt,e.SHAPE_MORPH,dt(t,n,this.exprPrev?.id??null),dt(t,n,this.expr?.id??null));return r(this.shapeAt,e.SHAPE_MORPH,i(this.shapePrev),i(this.shape))}get state(){return this.cur}reset(e,t){this.cur=e,this.prev=null,this.departFige=null,this.tCur=t,this.tPrev=t,this.posePhase=0,this.previousPosePhase=0,this.curMorph=null,this.blinkAt=-10}origine(e,t,n,clock=null){if(this.departFige)return this.departFige;if(!this.prev)return null;let r=H.get(this.prev),clk=clock??this.lastClock,prevT=this.prev===`work`&&clk!=null?clk+this.previousPosePhase:Math.max(0,e-this.tPrev+this.previousPosePhase);return this.posed(r,prevT,t,n)}poseComposee(e,clock=null){let t=H.get(this.cur),n=this.shapeAtTime(e),r=this.exprAtTime(e),clk=clock??this.lastClock,curT=this.cur===`work`&&clk!=null?clk+this.posePhase:Math.max(0,e-this.tCur+this.posePhase),i=this.posed(t,curT,n,r),a=e-this.tCur,morph=this.curMorph??t.morph;if(a>=morph)return i;let o=this.origine(e,n,r,clk);return o?ht(o,i,d.easeOutQuint(l(a/morph))):i}setState(e,t,n=0,morphOverride=null,clock=null){if(e===this.cur)return;let r=this.curMorph??H.get(this.cur).morph,i=this.prev!==null&&t-this.tCur<r;this.departFige=i?this.poseComposee(t,clock):null,this.prev=this.cur,this.tPrev=this.tCur,this.previousPosePhase=this.posePhase,this.posePhase=n,this.cur=e,this.tCur=t,this.curMorph=morphOverride,H.get(e)?.blinkIn&&(this.blinkAt=t)}sample(e,clock=null){if(clock!=null)this.lastClock=clock;let t=this.scale,n=H.get(this.cur),r=this.shapeAtTime(e),i=this.exprAtTime(e),clk=clock??this.lastClock,curT=this.cur===`work`&&clk!=null?clk+this.posePhase:Math.max(0,e-this.tCur+this.posePhase),a=this.posed(n,curT,r,i),o=this.decalageAtTime(e,this.cur),morph=this.curMorph??n.morph,s=e-this.tCur,c=s<morph?this.origine(e,r,i,clk):null;if(c){let t=d.easeOutQuint(l(s/morph));a=ht(c,a,t);let r=this.prev;if(r){let n=this.decalageAtTime(e,r);o={x:u(n.x,o.x,t),y:u(n.y,o.y,t)}}}let f=a.eyeAlpha>.01,p=this.lookAtTime(e),h=pe(e,{wander:f?(this.cur===`work`?.16:p.wander):0,blink:f}),_={yaw:u(a.gaze.yaw,p.yaw,p.mix)+h.dYaw-p.spin,pitch:u(a.gaze.pitch,p.pitch,p.mix)+h.dPitch,roll:a.gaze.roll+h.dRoll},v=l((e-this.blinkAt)/.2),y=v<1?Math.abs(v*2-1):1,b=Math.min(h.lid,y),x=a.offX+h.driftX,S=a.offY+h.driftY,ee=Ce(I({...a.sil,cx:a.sil.cx+x,cy:a.sil.cy+S,sy:a.sil.sy*h.breath},t,this.pts)),te=(e,t)=>we(a.sil.radii,Math.atan2(t,e)-a.sil.rot),ne=[];if(a.eyeAlpha>.01){let e=ce(_,t,a.split);for(let n=0;n<2;n++){let r=e[n];if(r.depth<=.02)continue;let i=a.eyes[n],s=te(r.x,r.y),c=(i.tilt??0)*Math.PI/180,u=Math.cos(c),d=Math.sin(c),f=r.a*u+r.c*d,p=r.b*u+r.d*d,h=-r.a*d+r.c*u,g=-r.b*d+r.d*u,_=me(Math.min(b,i.open));ne.push({d:Ae(i.w*t,i.h*t),matrix:`matrix(${m(f)},${m(p*_)},${m(h)},${m(g*_)},${m(r.x*s+(x+o.x)*t)},${m(r.y*s+(S+o.y)*t)})`,alpha:a.eyeAlpha*l(r.depth/.12)})}}let re=a.dots.filter(e=>e.opacity>.01&&e.r>5e-4).map(e=>({...e,x:(e.x+x)*t,y:(e.y+S)*t,r:e.r*t})),C=a.notif?te(a.notif.x,a.notif.y):1,w=a.notif?(a.notif.x*C+x)*t:0,T=a.notif?(a.notif.y*C+S)*t:0,ie=a.notif?{x:w,y:T,r:a.notif.r*t}:null,ae=a.notif?{x:w,y:T,r:a.notif.notch*t}:null;return{bodyPath:ee,bodyAlpha:a.bodyAlpha,eyes:ne,dots:re,dotsBehind:a.dotsBehind,arcs:a.arcs.filter(e=>e.opacity>.01).map(e=>g(e.seed,e.t,t,e.id,e.opacity)),notif:ie,notch:ae}}},W={idle:{duration:6.4,expression:`neutre`,pose:`idle`},think:{duration:6.4,expression:`attentif`,pose:`idle`},work:{duration:WORK_SCHEDULE.rollPeriod,expression:`attentif`,pose:`work`},done:{duration:WORK_SCHEDULE.completion.duration,expression:`neutre`,pose:WORK_SCHEDULE.completion.clip},wait:{duration:6.4,expression:`curieux`,pose:`idle`},confused:{duration:6.4,expression:`confus`,pose:`idle`},failed:{duration:6.4,expression:`triste`,pose:`idle`},asleep:{duration:6.4,expression:`somnolent`,pose:`idle`}};for(let e of Ke)e.id!==`idle`&&!W[e.id]&&(W[e.id]={duration:Math.max(e.duration,e.minDuration||0),expression:`neutre`,pose:e.id,once:[`wink`,`alert`,`exclaim`,`burst`,`swirl`].includes(e.id),fullBody:!e.baseBody});for(let e of ge.keys())W[`expression:`+e]={duration:6.4,expression:e,pose:`idle`};function workPhaseOf(seed){let h=2166136261;for(let ch of String(seed||``))h=Math.imul(h^ch.codePointAt(0),16777619)>>>0;return(h%720)/100}var _t=class{engine;motion=`idle`;changed=0;finished=!1;phase=0;constructor(e,t=`idle`,seed=``){let n=W[t]||W.idle;this.motion=W[t]?t:`idle`,this.phase=workPhaseOf(seed||e),this.engine=new gt(100,n.pose,Ie.get(a(e)).radii,ge.get(n.expression)),this.engine.posePhase=this.motion===`work`?this.phase:0}setSeed(seed){this.phase=workPhaseOf(seed);if(this.motion===`work`)this.engine.posePhase=this.phase}setShape(e,t){this.engine.setShape(Ie.get(a(e)).radii,t)}setMotion(e,t,morphOverride=null,clock=null){let n=W[e]?e:`idle`;if(n===this.motion)return;this.motion=n,this.changed=t,this.finished=!1;let r=W[n],morph=morphOverride??(n===`done`?WORK_SCHEDULE.completion.morph:n===`work`?WORK_SCHEDULE.morph:null);this.engine.setState(r.pose,t,n===`work`?this.phase:0,morph,clock),this.engine.setExpression(ge.get(r.expression),t)}sample(e,clock=null){let doneOutAt=Math.max(0,WORK_SCHEDULE.completion.duration-WORK_SCHEDULE.completion.morph);this.motion===`done`&&!this.finished&&e-this.changed>=doneOutAt&&(this.finished=!0,this.engine.setState(`idle`,e,0,WORK_SCHEDULE.completion.morph,clock));return this.engine.sample(e,clock)}},vt=`http://www.w3.org/2000/svg`,yt=0,G=(e,t={})=>{let n=document.createElementNS(vt,e);for(let[e,r]of Object.entries(t))n.setAttribute(e,String(r));return n};function bt(e,t){let n=[1,3,5].map(t=>parseInt(e.slice(t,t+2),16)/255);return n[0]*.2126+n[1]*.7152+n[2]*.0722>.69?`#485346`:t}var paperGrainReady=false;
function ensurePaperGrain(){
  if(paperGrainReady||typeof document===`undefined`)return;
  if(document.getElementById(`summon-paper-grain-defs`)){paperGrainReady=true;return;}
  let href=``;
  try{
    let cv=document.createElement(`canvas`);
    cv.width=cv.height=64;
    let ctx=cv.getContext(`2d`);
    if(ctx){
      let img=ctx.createImageData(64,64),d=img.data,rnd=p(12);
      for(let i=0;i<d.length;i+=4){
        let v=rnd();
        let shade=v>.5?255:24;
        let alpha=Math.round(Math.abs(v-.5)*2*180);
        d[i]=shade;d[i+1]=shade;d[i+2]=shade;d[i+3]=alpha;
      }
      ctx.putImageData(img,0,0);
      href=cv.toDataURL(`image/png`);
    }
  }catch{}
  if(!href)return;
  let host=document.body||document.documentElement;
  if(!host)return;
  let svg=G(`svg`,{id:`summon-paper-grain-defs`,"aria-hidden":`true`,focusable:`false`,style:`position:absolute;width:0;height:0;overflow:hidden;pointer-events:none`});
  let defs=G(`defs`);
  let pat=G(`pattern`,{id:`summon-paper-grain`,patternUnits:`userSpaceOnUse`,width:64,height:64});
  pat.append(G(`image`,{href,width:64,height:64}));
  defs.append(pat);
  svg.append(defs);
  host.append(svg);
  paperGrainReady=true;
}
var staticHtmlCache=new Map;
var xt=class{
  svg;rig;appearance;time=0;seen=0;requested=`idle`;completedUntil=0;preview=!1;nextExpression=0;
  workRollAt=0;activeGesture=null;gestureUntil=0;lastGesture=null;
  followPointer=!1;aiming=!1;tracking=!1;
  body;backing;edge;maskBody;eyes;groupOutline;groupBackingOutline;
  backArcs;frontArcs;backDots;frontDots;material;notification;notch;paperFill;
  palette={};paletteFrom={};paletteTarget={};paletteChanged=0;paletteSettled=!0;
  lastBodyPath=``;lastBodyAlpha=``;lastEyes=[``,``];hadDots=!1;lastNotif=``;lastNotch=``;
  lastAimKey=``;lastWallMs=0;
  constructor(e,t,n,rOverride,identity=``){
    ensurePaperGrain();
    this.appearance=e,this.rig=new _t(e.shape,n,identity||`${e.shape}|${e.color}`),this.requested=n;
    if(n===`work`)this.workRollAt=WORK_SCHEDULE.rollPeriod;
    let r=rOverride||`paper-avatar-${++yt}`;
    this.svg=G(`svg`,{xmlns:vt,viewBox:`-105.333 -105.333 210.666 210.666`,width:t,height:t,"aria-hidden":`true`,class:`summon-bot-face`,style:`display:block;flex:none;overflow:visible`});
    let i=G(`defs`),a=G(`mask`,{id:`${r}-mask`,maskUnits:`userSpaceOnUse`,x:-158,y:-158,width:316,height:316});
    this.maskBody=G(`path`,{fill:`#fff`}),a.append(this.maskBody);
    this.eyes=[G(`path`,{fill:`#000`}),G(`path`,{fill:`#000`})];
    this.notch=G(`circle`,{fill:`#000`});
    a.append(...this.eyes,this.notch),i.append(a);
    this.backArcs=G(`g`),this.frontArcs=G(`g`),this.backDots=G(`g`),this.frontDots=G(`g`);
    this.notification=G(`circle`,{fill:`#6A92BA`,display:`none`});
    this.groupOutline=G(`path`,{class:`paper-avatar-outline`,display:`none`});
    this.groupBackingOutline=G(`path`,{class:`paper-avatar-outline`,display:`none`,transform:`translate(4.5 5.5) rotate(-3)`});
    this.backing=G(`path`,{transform:`translate(4.5 5.5) rotate(-3)`,stroke:`#CFC4AB`,"stroke-width":.65});
    this.body=G(`path`);
    this.edge=G(`path`,{fill:`none`,"stroke-opacity":.16,"stroke-width":.75});
    let s=G(`g`,{mask:`url(#${r}-mask)`});
    this.paperFill=G(`rect`,{x:-158,y:-158,width:316,height:316,"data-paper-fill":``});
    s.append(this.paperFill,G(`rect`,{x:-158,y:-158,width:316,height:316,fill:`url(#summon-paper-grain)`,opacity:.16}));
    this.material=G(`g`);
    this.material.append(this.groupBackingOutline,this.groupOutline,this.backing,this.body,s,this.edge);
    this.svg.append(i,this.backArcs,this.backDots,this.material,this.frontDots,this.notification,this.frontArcs);
    this.setAppearance(e),this.draw(this.rig.sample(0,0));
  }
  setAppearance(e){
    e.shape!==this.appearance.shape&&this.rig.setShape(e.shape,this.time);
    let t={paint:e.color,back:e.secondary,eyes:bt(e.color,e.paper),edge:e.ink};
    if(t.paint!==this.paletteTarget.paint||t.back!==this.paletteTarget.back||t.eyes!==this.paletteTarget.eyes||t.edge!==this.paletteTarget.edge){
      this.paletteFrom={...this.palette};
      this.paletteTarget=t;
      this.paletteChanged=this.time;
      let instant=!this.palette.paint||q.matches;
      if(instant)this.palette={...t};
      this.paletteSettled=!1;
    }
    this.appearance=e;
    if(!this.paletteSettled)this.paintPalette();
  }
  paintPalette(){
    if(this.paletteSettled)return;
    let raw=q.matches?1:Math.min(1,(this.time-this.paletteChanged)/.42);
    let e=1-(1-raw)**3;
    for(let[t,n]of Object.entries(this.paletteTarget)){
      let r=this.paletteFrom[t]||n;
      this.palette[t]=raw>=1?n:`#`+[1,3,5].map(t=>Math.round(parseInt(r.slice(t,t+2),16)+(parseInt(n.slice(t,t+2),16)-parseInt(r.slice(t,t+2),16))*e).toString(16).padStart(2,`0`)).join(``);
    }
    this.backing.setAttribute(`fill`,this.palette.back);
    this.body.setAttribute(`fill`,this.palette.eyes);
    this.edge.setAttribute(`stroke`,this.palette.edge);
    this.paperFill.setAttribute(`fill`,this.palette.paint);
    if(raw>=1)this.paletteSettled=!0;
  }
  arcs(e,t,n){
    for(;e.children.length>t.length;)e.lastElementChild.remove();
    for(let r=0;r<t.length;r++){
      let item=t[r],i=e.children[r];
      if(!i){i=G(`path`,{fill:`none`,"stroke-linecap":`round`});e.append(i);}
      i.setAttribute(`d`,item[n]);
      i.setAttribute(`stroke`,this.appearance.color);
      i.setAttribute(`stroke-width`,String(item.width));
      i.setAttribute(`opacity`,String(item.opacity*.8));
    }
  }
  draw(e){
    if(e.bodyPath!==this.lastBodyPath){
      this.lastBodyPath=e.bodyPath;
      this.body.setAttribute(`d`,e.bodyPath);
      this.backing.setAttribute(`d`,e.bodyPath);
      this.edge.setAttribute(`d`,e.bodyPath);
      this.maskBody.setAttribute(`d`,e.bodyPath);
      this.groupOutline.setAttribute(`d`,e.bodyPath);
      this.groupBackingOutline.setAttribute(`d`,e.bodyPath);
    }
    for(let t=0;t<2;t++){
      let eye=e.eyes[t],n=this.eyes[t];
      if(!eye){
        if(this.lastEyes[t]!==`none`){this.lastEyes[t]=`none`;n.setAttribute(`opacity`,`0`);}
        continue;
      }
      let sig=`${eye.d}|${eye.matrix}|${eye.alpha}`;
      if(sig!==this.lastEyes[t]){
        this.lastEyes[t]=sig;
        n.setAttribute(`d`,eye.d);
        n.setAttribute(`transform`,eye.matrix);
        n.setAttribute(`opacity`,String(eye.alpha));
      }
    }
    if(e.arcs.length||this.backArcs.children.length)this.arcs(this.backArcs,e.arcs,`back`);
    if(e.arcs.length||this.frontArcs.children.length)this.arcs(this.frontArcs,e.arcs,`front`);
    let alphaStr=String(e.bodyAlpha);
    if(alphaStr!==this.lastBodyAlpha){this.lastBodyAlpha=alphaStr;this.material.setAttribute(`opacity`,alphaStr);}
    if(e.dots.length||this.hadDots){
      this.backDots.replaceChildren();
      this.frontDots.replaceChildren();
      this.hadDots=e.dots.length>0;
      if(this.hadDots){
        let t=e.dotsBehind?this.backDots:this.frontDots;
        for(let n of e.dots){
          let attrs=n.d?{d:n.d,transform:`translate(${n.x} ${n.y}) rotate(${n.rot||0})`}:{cx:n.x,cy:n.y,r:n.r};
          t.append(G(n.d?`path`:`circle`,{...attrs,fill:n.color||this.appearance.color,opacity:n.opacity,stroke:this.appearance.ink,"stroke-width":.5,"stroke-opacity":.12}));
        }
      }
    }
    let notifSig=e.notif?`${e.notif.x},${e.notif.y},${e.notif.r}`:`none`;
    if(notifSig!==this.lastNotif){
      this.lastNotif=notifSig;
      this.notification.setAttribute(`display`,e.notif?`inline`:`none`);
      if(e.notif){this.notification.setAttribute(`cx`,String(e.notif.x));this.notification.setAttribute(`cy`,String(e.notif.y));this.notification.setAttribute(`r`,String(e.notif.r));}
    }
    let notchSig=e.notch?`${e.notch.x},${e.notch.y},${e.notch.r}`:`none`;
    if(notchSig!==this.lastNotch){
      this.lastNotch=notchSig;
      this.notch.setAttribute(`display`,e.notch?`inline`:`none`);
      if(e.notch){this.notch.setAttribute(`cx`,String(e.notch.x));this.notch.setAttribute(`cy`,String(e.notch.y));this.notch.setAttribute(`r`,String(e.notch.r));}
    }
  }
  resetAim(){
    if(this.aiming){
      this.rig.engine.setLook(null,this.time-(q.matches?.45:0),.45);
      for(let e of[`--paper-look-x`,`--paper-look-y`,`--paper-look-tilt`])this.svg.style.removeProperty(e);
      this.aiming=!1,this.tracking=!1,this.lastAimKey=``;
    }
  }
  clearWorkGesture(){
    this.workRollAt=0;
    this.activeGesture=null;
    this.gestureUntil=0;
  }
  pickWorkGesture(){
    let pool=WORK_SCHEDULE.gestures.filter(id=>id!==this.lastGesture&&H.has(id));
    if(!pool.length)pool=WORK_SCHEDULE.gestures.filter(id=>H.has(id));
    if(!pool.length)return null;
    let chosen=pool[Math.floor(Math.random()*pool.length)];
    this.lastGesture=chosen;
    return chosen;
  }
  changeMotion(e,morphOverride=null,clock=null){e===this.rig.motion||J&&this.tracking||this.resetAim(),this.rig.setMotion(e,this.time,morphOverride,clock);}
  setMotion(e){
    if(e===this.requested)return;
    let completed=!q.matches&&e===`idle`&&[`work`,`think`].includes(this.requested);
    this.requested=e;
    this.clearWorkGesture();
    if(completed){
      this.completedUntil=this.time+WORK_SCHEDULE.completion.duration;
      this.changeMotion(`done`,WORK_SCHEDULE.completion.morph);
      return;
    }
    this.completedUntil=0;
    if(e===`work`){
      this.workRollAt=this.time+WORK_SCHEDULE.rollPeriod;
      this.changeMotion(`work`,WORK_SCHEDULE.morph);
    }else{
      this.changeMotion(e);
    }
  }
  greet(e=!1){
    if(!q.matches&&(this.changeMotion(`expression:heureux`),this.completedUntil=this.time+1.8,this.nextExpression=this.time+5,e)){
      let anim=this.svg.animate([{opacity:0,transform:`translateY(18px) scale(.08)`},{opacity:1,transform:`translateY(-5px) scale(1.08)`,offset:.65},{opacity:1,transform:`none`}],{duration:820,delay:120,easing:`cubic-bezier(.22,.8,.22,1)`,fill:`both`});
      anim.finished.then(()=>anim.cancel()).catch(()=>{});
    }
  }
  aim(e){
    if(!this.followPointer||q.matches)this.resetAim();
    else if(J&&canRun()&&e&&e.width>0&&e.height>0){
      let aimKey=`${Math.round(J.x)},${Math.round(J.y)},${Math.round(e.left)},${Math.round(e.top)}`;
      if(aimKey===this.lastAimKey&&this.tracking)return;
      this.lastAimKey=aimKey;
      let t=Math.tanh((J.x-e.left-e.width/2)/Math.max(180,innerWidth*.35)),n=Math.tanh((J.y-e.top-e.height/2)/Math.max(140,innerHeight*.35));
      this.rig.engine.setLook({yaw:t*32,pitch:-n*25,mix:1,spin:0,wander:0},this.time,.22);
      this.svg.style.setProperty(`--paper-look-x`,`${(t*1.6).toFixed(2)}px`);
      this.svg.style.setProperty(`--paper-look-y`,`${(n*1.25).toFixed(2)}px`);
      this.svg.style.setProperty(`--paper-look-tilt`,`${(t*4).toFixed(2)}deg`);
      this.aiming=!0,this.tracking=!0;
    }else if(this.tracking){
      this.rig.engine.holdLook(this.time);
      this.tracking=!1;
      this.lastAimKey=``;
    }
  }
  isActive(now){
    if(this.rig.motion!==`idle`)return!0;
    if(this.completedUntil>0&&this.time<this.completedUntil)return!0;
    if(!this.paletteSettled)return!0;
    let eng=this.rig.engine;
    let curMorph=(eng.curMorph??H.get(eng.cur)?.morph??.5)+.06;
    if(eng.prev!==null&&this.time-eng.tCur<curMorph)return!0;
    if(this.time-eng.shapeAt<.5||this.time-eng.exprAt<.5||this.time-eng.lookAt<eng.lookMorph+.06)return!0;
    if(this.time-eng.blinkAt<.24)return!0;
    if(fe(this.time)<.999)return!0;
    if(this.followPointer&&J&&now-lastPointerMove<700)return!0;
    return!1;
  }
  nextWakeMs(){
    let waitSec=4;
    if(this.time>890)this.time=this.time%880;
    for(let i=0;i<ue.length;i++){
      if(ue[i]>this.time){waitSec=Math.min(waitSec,ue[i]-this.time);break;}
    }
    if(this.preview&&this.requested===`idle`&&this.nextExpression>this.time){
      waitSec=Math.min(waitSec,this.nextExpression-this.time);
    }
    return Math.max(80,Math.min(5000,Math.round(waitSec*1e3)));
  }
  tick(e,clock=null){
    if(this.time>895&&this.rig.motion===`idle`&&!this.completedUntil)this.time=this.time%880;
    this.time+=e;
    if(!this.paletteSettled)this.paintPalette();
    if(this.completedUntil&&this.time>=this.completedUntil){
      this.completedUntil=0;
      this.changeMotion(this.requested,this.requested===`work`?WORK_SCHEDULE.morph:null,clock);
    }
    if(this.requested===`work`&&!this.completedUntil){
      if(this.activeGesture){
        if(this.time>=this.gestureUntil){
          this.activeGesture=null;
          this.gestureUntil=0;
          this.workRollAt=this.time+WORK_SCHEDULE.rollPeriod;
          this.changeMotion(`work`,WORK_SCHEDULE.morph,clock);
        }
      }else if(this.workRollAt&&this.time>=this.workRollAt){
        if(Math.random()<WORK_SCHEDULE.gestureChance){
          let gesture=this.pickWorkGesture();
          if(gesture){
            let dur=W[gesture]?.duration||H.get(gesture)?.duration||1.8;
            this.activeGesture=gesture;
            this.gestureUntil=this.time+dur;
            this.workRollAt=0;
            this.changeMotion(gesture,WORK_SCHEDULE.morph,clock);
          }else{
            this.workRollAt=this.time+WORK_SCHEDULE.rollPeriod;
          }
        }else{
          this.workRollAt=this.time+WORK_SCHEDULE.rollPeriod;
        }
      }
    }
    if(this.preview&&this.requested===`idle`&&!this.completedUntil&&this.time>=this.nextExpression){
      let exprs=[`curieux`,`heureux`,`attentif`,`timide`];
      this.changeMotion(`expression:`+exprs[Math.floor(Math.random()*exprs.length)]);
      this.completedUntil=this.time+1.8;
      this.nextExpression=this.time+5+Math.random()*3;
    }
    this.draw(this.rig.sample(this.time,clock));
  }
},K=new Map,q=matchMedia(`(prefers-reduced-motion: reduce)`),J=null,Y=0,X=0,Z=0,sleepTimer=0,lastPointerMove=0,windowActive=!document.hidden;
function canRun(){
  return windowActive&&!document.hidden&&!q.matches&&!document.documentElement.classList.contains(`summon-resizing`);
}
function stopLoop(){
  if(Y){cancelAnimationFrame(Y);Y=0;}
  if(sleepTimer){clearTimeout(sleepTimer);sleepTimer=0;}
  X=0;Z=0;
}
function St(e={},t=40,n={}){
  let r=o(e),i=Math.max(8,Math.min(512,Number(t)||40));
  if(r.image)return`<img class="summon-bot-face" src="${r.image}" width="${i}" height="${i}" alt="" style="object-fit:cover;border-radius:22%;flex:none">`;
  let state=n.state||`idle`,isStatic=!(!n.static&&n.key);
  if(isStatic&&!n.preview&&!n.intro&&!n.followPointer){
    let cacheKey=`${r.shape}|${r.color}|${r.secondary}|${r.ink}|${r.paper}|${i}|${state}`;
    let tpl=staticHtmlCache.get(cacheKey);
    if(!tpl){
      let a=new xt(r,i,state,`__MASK_ID__`);
      a.svg.dataset.paperAvatar=JSON.stringify(r);
      a.svg.dataset.avatarKey=``;
      a.svg.dataset.paperState=state;
      a.svg.dataset.paperStatic=`true`;
      a.svg.dataset.paperPreview=`false`;
      a.svg.dataset.paperIntro=`false`;
      a.svg.dataset.paperFollowPointer=`false`;
      tpl=a.svg.outerHTML;
      if(staticHtmlCache.size>=256)staticHtmlCache.clear();
      staticHtmlCache.set(cacheKey,tpl);
    }
    return tpl.replaceAll(`__MASK_ID__`,`paper-avatar-${++yt}`);
  }
  let a=new xt(r,i,state,null,n.identity||``);
  return a.svg.dataset.paperAvatar=JSON.stringify(r),a.svg.dataset.avatarKey=n.key||``,a.svg.dataset.paperIdentity=n.identity||``,a.svg.dataset.paperState=state,a.svg.dataset.paperStatic=String(isStatic),a.svg.dataset.paperPreview=String(!!n.preview),a.svg.dataset.paperIntro=String(!!n.intro),a.svg.dataset.paperFollowPointer=String(!!n.followPointer),a.svg.outerHTML;
}
function Ct(e=document){
  ensurePaperGrain();
  let t=[...e.matches?.(`[data-paper-avatar]`)?[e]:[],...e.querySelectorAll(`[data-paper-avatar]`)];
  let now=performance.now();
  for(let node of t){
    if(node.dataset.paperStatic===`true`||node.closest(`[data-motion-ghost]`))continue;
    let key=node.dataset.avatarKey;
    if(!key)continue;
    let n;
    try{n=o(JSON.parse(node.dataset.paperAvatar));}catch{continue;}
    let identity=node.dataset.paperIdentity||``;
    let r=K.get(key),isNew=!r,a=node.dataset.paperPreview===`true`,s=node.dataset.paperIntro===`true`;
    if(!r){r=new xt(n,Number(node.getAttribute(`width`)),node.dataset.paperState||`idle`,null,identity);K.set(key,r);}
    else if(identity)r.rig.setSeed(identity);
    r.preview=a;
    r.followPointer=node.dataset.paperFollowPointer===`true`;
    r.setAppearance(n);
    r.setMotion(node.dataset.paperState||`idle`);
    if(node!==r.svg){
      r.svg.dataset.paperAvatar=JSON.stringify(n);
      r.svg.dataset.avatarKey=key;
      r.svg.dataset.paperIdentity=identity;
      r.svg.dataset.paperState=node.dataset.paperState||`idle`;
      r.svg.dataset.paperStatic=`false`;
      r.svg.setAttribute(`width`,node.getAttribute(`width`)||`40`);
      r.svg.setAttribute(`height`,node.getAttribute(`height`)||`40`);
      node.replaceWith(r.svg);
    }
    r.seen=now;
    r.lastWallMs=now;
    if(isNew||q.matches)r.draw(r.rig.sample(r.time,now/1e3));
    r.svg.dataset.paperPreview=String(a);
    r.svg.dataset.paperIntro=String(s);
    r.svg.dataset.paperFollowPointer=String(r.followPointer);
    if(isNew&&s)r.greet(!0);
  }
  Q();
}
function wt(e){
  Y=0;
  if(!canRun()||!K.size)return;
  let t=X?Math.min((e-X)/1e3,.064):0;
  X=e;
  if(Z&&e-Z<1e3/34){Y=requestAnimationFrame(wt);return;}
  let n=Z?Math.min((e-Z)/1e3,.064):t;
  Z=e;
  let clock=e/1e3;
  // Pass 1 (READ ONLY): measure visible avatars to avoid layout thrashing.
  let visible=[];
  for(let[key,i]of K){
    if(!i.svg.isConnected){if(e-i.seen>5e3)K.delete(key);continue;}
    let a=i.svg.getBoundingClientRect();
    if(!a.width||!a.height||a.bottom<0||a.top>innerHeight||a.right<0||a.left>innerWidth)continue;
    visible.push({i,a});
  }
  // Pass 2 (WRITE ONLY): apply aim and sample poses.
  let anyActive=!1,minWake=5000;
  for(let{i,a}of visible){
    let step=n;
    if(i.lastWallMs&&e-i.lastWallMs>150){
      // Woke from idle sleep: advance clock cleanly by elapsed wall time so blinks/expressions stay on schedule.
      step=Math.min((e-i.lastWallMs)/1e3,5);
    }
    i.seen=e;
    i.lastWallMs=e;
    if(i.followPointer||i.aiming)i.aim(a);
    i.tick(step,clock);
    if(i.isActive(e))anyActive=!0;
    else minWake=Math.min(minWake,i.nextWakeMs());
  }
  if(anyActive){
    Y=requestAnimationFrame(wt);
  }else if(visible.length&&canRun()){
    X=0;Z=0;
    if(!sleepTimer)sleepTimer=setTimeout(()=>{sleepTimer=0;Q();},minWake);
  }
}
function Q(){
  if(!canRun()||!K.size)return;
  if(sleepTimer){clearTimeout(sleepTimer);sleepTimer=0;}
  if(!Y){X=0;Z=0;Y=requestAnimationFrame(wt);}
}
function hasPointerFollower(){
  for(let i of K.values())if(i.followPointer&&i.svg.isConnected)return!0;
  return!1;
}
function $(){J=null;if(hasPointerFollower()&&canRun())Q();}
function setActive(active){
  windowActive=Boolean(active);
  if(!windowActive){J=null;stopLoop();}
  else Q();
}
window.addEventListener(`pointermove`,e=>{
  if(e.pointerType===`touch`){J=null;return;}
  if(!canRun()||!hasPointerFollower())return;
  J={x:e.clientX,y:e.clientY};
  lastPointerMove=performance.now();
  Q();
},{passive:!0,capture:!0});
window.addEventListener(`pointerdown`,e=>{e.pointerType===`touch`&&$();},{passive:!0});
document.addEventListener(`pointerleave`,$);
window.addEventListener(`pointercancel`,$);
window.addEventListener(`blur`,()=>{J=null;});
window.addEventListener(`focus`,()=>{windowActive=!0;Q();});
document.addEventListener(`visibilitychange`,()=>{
  if(document.hidden){windowActive=!1;J=null;stopLoop();}
  else{windowActive=!0;Q();}
});
document.addEventListener(`scroll`,()=>{if(K.size&&!Y&&canRun())Q();},{passive:!0,capture:!0});
q.addEventListener(`change`,()=>{
  if(q.matches){
    J=null;stopLoop();
    for(let i of K.values())i.aim(),i.draw(i.rig.sample(i.time));
  }else Q();
});
function Tt(e){for(let t of e.querySelectorAll(`[data-avatar-key]`))K.get(t.dataset.avatarKey||``)?.greet();Q();}
function Et(e){K.delete(e);}
function hasKey(e){return K.has(e);}
Object.assign(window,{SummonAvatars:Object.freeze({shapes:e,colors:t.map(e=>e.color),templates:t,normalize:o,defaults:s,render:St,hydrate:Ct,greet:Tt,release:Et,has:hasKey,setActive,capture(){},states:Object.keys(W)})});})();