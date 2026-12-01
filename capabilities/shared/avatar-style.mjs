// Shared paper avatar identities. Animation geometry is supplied by Bloub (MIT).
export const paperShapes = [
  ['cercle','圆形'],['galet','卵石'],['squircle','圆角方形'],['capsule','胶囊'],
  ['triangle','三角形'],['hexagone','六边形'],['nuage','云朵'],['goutte','水滴'],
].map(([id,label])=>({id,label}));
export const paperTemplates = [
  ['olive','橄榄绿','#7D824B'],['sage','鼠尾草','#648468'],['clay','陶土红','#B2634F'],
  ['apricot','杏褐色','#BC8053'],['ochre','赭石黄','#A87932'],['mist','雾蓝','#597C91'],
  ['violet','灰紫','#867399'],['rose','豆沙粉','#AF7286'],['graphite','石墨蓝','#4D5C69'],
  ['kraft','牛皮棕','#927057'],['stone','暖石灰','#898B80'],['natural','原色纸','#DED1B2'],
].map(([id,name,color])=>({id,name,color,secondary:'#E6DDC8',ink:'#414A3C',paper:'#FFFBF0'}));
const validHex=(value,fallback)=>typeof value==='string'&&/^#[\da-f]{6}$/i.test(value)?value.toUpperCase():fallback;
export function paperShape(shape) {
  return paperShapes.some(item => item.id === shape) ? shape : 'cercle';
}
export function normalizePaperAvatar(value = {}) {
  return {
    shape: paperShape(value.shape),
    color: validHex(value.color, '#7D824B'),
    secondary: validHex(value.secondary, '#E6DDC8'),
    ink: validHex(value.ink, '#414A3C'),
    paper: validHex(value.paper, '#FFFBF0'),
    image: typeof value.image === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value.image) ? value.image : null,
  };
}
export function defaultPaperAvatar(botId,index=0){
  const known={'bot-engineer':['squircle',5],'bot-components':['hexagone',0],'bot-qa':['nuage',6],lumi:['cercle',0],'bot-lumi':['cercle',0],'bot-entry':['cercle',0],'bot-chatroom':['capsule',1],'bot-manager':['hexagone',8],'bot-memory':['galet',1]};
  let value=5381;for(const c of String(botId||`bot-${index}`))value=(Math.imul(value,33)^c.codePointAt(0))>>>0;
  const [shape,palette]=known[botId]||[paperShapes[value%paperShapes.length].id,value%paperTemplates.length];
  return normalizePaperAvatar({shape,...paperTemplates[palette],image:null});
}
