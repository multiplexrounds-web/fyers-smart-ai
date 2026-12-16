import React,{useEffect,useMemo,useRef,useState} from 'react';
import * as Notifications from 'expo-notifications';
import {AppState,Linking,SafeAreaView,View,Text as RNText,ScrollView,TextInput,TouchableOpacity,StatusBar,StyleSheet,Switch,Image,Alert,Animated,PanResponder,Dimensions} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { analyzeBreakout } from './breakout_intelligence';
import { buildBreakoutRadar } from './breakout_radar';
import { buildStrikePulse, buildOptionGreeks } from './strikepulse';

Notifications.setNotificationHandler({handleNotification:async()=>({shouldShowAlert:true,shouldShowBanner:true,shouldShowList:true,shouldPlaySound:true,shouldSetBadge:false})});
const NOTIFICATION_TYPES=[['trade','AI Smart Trade Decision','BUY CE / BUY PE signals'],['breakout','Breakout / Breakdown','Confirmed market breakouts'],['option','Option Chain AI','Smart Money OI and trap alerts'],['levels','Support & Resistance','Important level alerts'],['sentiment','Market Sentiment','Bullish / Bearish changes'],['scalping','AI Smart Scalping','New valid scalping setups']];
const NOTIFICATION_CHANNELS={trade:{id:'vgrow-ai-trade',name:'AI Smart Trade Decision',sound:'ai_trade.wav'},breakout:{id:'vgrow-breakout',name:'Breakout / Breakdown',sound:'breakout.wav'},option:{id:'vgrow-option-chain',name:'Option Chain AI',sound:'option_chain.wav'},levels:{id:'vgrow-support-resistance',name:'Support & Resistance',sound:'support_resistance.wav'},sentiment:{id:'vgrow-market-sentiment',name:'Market Sentiment',sound:'market_sentiment.wav'},scalping:{id:'vgrow-ai-scalping',name:'AI Smart Scalping',sound:'scalping.wav'}};
let notificationChannelsSetup=null;
async function ensureNotificationChannels(){
 if(!notificationChannelsSetup){
  notificationChannelsSetup=(async()=>{
   for(const channel of Object.values(NOTIFICATION_CHANNELS)){
    await Notifications.setNotificationChannelAsync(channel.id,{name:channel.name,importance:Notifications.AndroidImportance.HIGH,sound:channel.sound,vibrationPattern:[0,150,80,150],enableVibrate:true});
   }
  })().catch(error=>{notificationChannelsSetup=null;throw error;});
 }
 return notificationChannelsSetup;
}

const MAIN_SWIPE_PAGES=['home','chart','ai','watchlist','settings'];
const HOME_MARKET_INDICES=['NIFTY 50','BANK NIFTY','FINNIFTY','SENSEX'];
const HOME_EXPLORE_ITEMS=[{id:'chart',name:'Advanced Charts',desc:'Candlestick • Timeframes',symbol:'📊'},{id:'ai',name:'AI Analysis',desc:'Signals • Probability',symbol:'✨'},{id:'options',name:'Option Chain',desc:'Calls • Puts • OI',symbol:'🧩'},{id:'scalping',name:'AI Smart Scalping',desc:'Manual strike • CE / PE / WAIT',symbol:'⚡'},{id:'performance',name:'AI Performance Center',desc:'Daily accuracy • Success rate • Calendar',symbol:'🎯'},{id:'technical',name:'Technical Analysis',desc:'RSI • MACD • VWAP',symbol:'📉'},{id:'risk',name:'Risk Meter',desc:'Market risk overview',symbol:'🛡️'},{id:'watchlist',name:'SCandle Engine',desc:'New engine section',symbol:'⭐'},{id:'settings',name:'Settings',desc:'Themes • Language',symbol:'⚙️'}];
const CHART_TIMEFRAMES=[['1m','1'],['3m','3'],['5m','5'],['10m','10'],['15m','15'],['30m','30'],['1h','60'],['2h','120'],['4h','240'],['Daily','D']];
async function sendMarketAlert(type,title,body,dedupeKey){
 const enabled=(await SecureStore.getItemAsync('vgrow_notifications_enabled'))==='enabled';
 const preference=await SecureStore.getItemAsync('vgrow_notify_pref_'+type);
 if(!enabled||preference==='disabled')return false;
 const key='vgrow_alert_last_'+type;
 if(dedupeKey&&await SecureStore.getItemAsync(key)===dedupeKey)return false;
 await ensureNotificationChannels();
 const sound=(await SecureStore.getItemAsync('vgrow_notify_sound'))!=='disabled';
 const vibration=(await SecureStore.getItemAsync('vgrow_notify_vibration'))!=='disabled';
 await Notifications.scheduleNotificationAsync({content:{title:'Vgrow • '+title,body,sound:sound?NOTIFICATION_CHANNELS[type].sound:false,data:{type}},trigger:{type:Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,seconds:1,channelId:NOTIFICATION_CHANNELS[type].id}});
 if(dedupeKey)await SecureStore.setItemAsync(key,dedupeKey);
 return true;
}
async function notifyOnStateChange(type,state,title,body,notifyWait=false){
 const key='vgrow_alert_state_'+type;
 const previous=await SecureStore.getItemAsync(key);
 await SecureStore.setItemAsync(key,state);
 if(previous===null||previous===state)return false;
 if(state==='WAIT'&&!notifyWait)return false;
 return sendMarketAlert(type,title,body,type+':'+state+':'+Date.now());
}
async function processMarketAlerts(index,analysis,quotes,optionChain,selectedStrike,selectedType,centralDecision){
 if(analysis?.status!=='live'||analysis?.ai_analysis?.status!=='live')return;
 const ai=analysis.ai_analysis||{},candles=Array.isArray(analysis.candles)?analysis.candles:[];
 const last=candles[candles.length-1],prev=candles[candles.length-2];
 const stamp=String(last?.time||analysis.last_updated||'');
 const price=Number(last?.close),ind=analysis.indicators||{};
 const valid=n=>n!==null&&n!==undefined&&Number.isFinite(Number(n));
 if(!last||!stamp||!valid(price)||price<=0)return;
 const chainLive=optionChain?.status==='live'&&Array.isArray(optionChain.options_chain)&&optionChain.options_chain.length>0;
 const rows=chainLive?optionChain.options_chain:[];
 const pcr=Number(optionChain?.summary?.pcr);
 const risk=Number(ai.risk_score);
 const quoteRows=Array.isArray(quotes?.quotes)?quotes.quotes:[];
 const usable=quoteRows.reduce((stats,q)=>{if(valid(q?.change_percent)){stats.length++;const change=Number(q.change_percent);if(change>0)stats.up++;else if(change<0)stats.down++;}return stats;},{length:0,up:0,down:0});
 const sentimentUp=usable.up;
 const sentimentDown=usable.down;
 const sentimentLabel=usable.length?(sentimentUp/usable.length>=0.6?'BULLISH':sentimentDown/usable.length>=0.6?'BEARISH':'NEUTRAL'):'WAITING';
 const spot=Number(optionChain?.underlying_value);
 const atmStrike=chainLive&&Number.isFinite(spot)?rows.reduce((best,row)=>Math.abs(Number(row.strike_price)-spot)<Math.abs(Number(best.strike_price)-spot)?row:best,rows[0])?.strike_price:null;
 const atmCall=rows.find(row=>Number(row.strike_price)===Number(atmStrike)&&row.option_type==='CE');
 const atmPut=rows.find(row=>Number(row.strike_price)===Number(atmStrike)&&row.option_type==='PE');
 const optionConfirmationReady=!!(chainLive&&Number(optionChain?.summary?.call_oi)>0&&Number(optionChain?.summary?.put_oi)>0);
 const decisionPayload=centralDecision||null;
 const contexts=decisionPayload?.tool_contexts||{};
 const tradeReady=chainLive&&valid(pcr)&&valid(risk)&&risk<65&&decisionPayload?.status==='ready';
 const trade=tradeReady?decisionPayload.smart_trade_signal:'WAIT';
 if(tradeReady)await notifyOnStateChange('trade',trade,'AI Smart Trade Decision',trade+' • '+index+' | PCR '+pcr.toFixed(2)+' | Risk '+Math.round(risk)+'/100',true);
 const breakout=contexts.breakout_detection?.status||'PENDING';
 if(['BREAKOUT','BREAKDOWN'].includes(breakout))await sendMarketAlert('breakout','Breakout / Breakdown',(breakout==='BREAKOUT'?'Confirmed upside breakout':'Confirmed downside breakdown')+' • '+index+' • '+price,stamp+':'+breakout);
 if(chainLive&&contexts.option_chain?.status==='ready'){
  const top=contexts.option_chain.strongest_oi_signal;
  if(top){const oiStamp=String(optionChain.last_updated||optionChain.timestamp||stamp);await sendMarketAlert('option','Option Chain AI',top.signal+' • '+top.option_type+' '+top.strike_price+' • OI change '+top.oi_change,oiStamp+':'+top.option_type+':'+top.strike_price+':'+top.signal);}
  const centralLevels=contexts.support_resistance;
  const resistance=centralLevels?.status==='ready'?Number(centralLevels.resistance):null;
  const support=centralLevels?.status==='ready'?Number(centralLevels.support):null;
  if(prev&&valid(prev.close)){
   const prior=Number(prev.close);
   if(valid(resistance)&&prior<resistance&&price>=resistance)await sendMarketAlert('levels','Support & Resistance','Price crossed central resistance '+resistance+' • '+index,stamp+':RES:'+resistance);
   if(valid(support)&&prior>support&&price<=support)await sendMarketAlert('levels','Support & Resistance','Price crossed central support '+support+' • '+index,stamp+':SUP:'+support);
  }
 }
 if(quotes?.status==='live'&&usable.length&&contexts.market_sentiment?.status==='ready'){
  const sentiment=contexts.market_sentiment.label;
  await notifyOnStateChange('sentiment',sentiment,'Market Sentiment',sentiment+' breadth • '+sentimentUp+' advances / '+sentimentDown+' declines',false);
 }
 if(chainLive&&selectedStrike!==null&&selectedStrike!==undefined&&selectedType){
  const contract=rows.find(r=>Number(r.strike_price)===Number(selectedStrike)&&r.option_type===selectedType);
  const relVol=candles.length>=21&&Number(last.volume)>0?Number(last.volume)/(candles.slice(-21,-1).reduce((sum,c)=>sum+Number(c.volume||0),0)/20||1):null;
  const greeksReady=contract&&['delta','gamma','theta','vega','iv'].every(k=>valid(contract[k]));
  const oiReady=contract&&valid(contract.oi)&&valid(contract.oi_change);
  const volumeReady=contract&&Number(contract.volume)>0&&relVol!==null&&relVol>=1;
  const trendUp=Number(ind.ema20)>Number(ind.ema50)&&Number(ind.rsi14)>=55&&Number(ind.macd)>Number(ind.macd_signal)&&Number(ind.vwap)>0&&price>=Number(ind.vwap);
  const trendDown=Number(ind.ema20)<Number(ind.ema50)&&Number(ind.rsi14)<=45&&Number(ind.macd)<Number(ind.macd_signal)&&Number(ind.vwap)>0&&price<=Number(ind.vwap);
  const priceUp=!!(prev&&price>Number(prev.close)&&breakout==='BREAKOUT'),priceDown=!!(prev&&price<Number(prev.close)&&breakout==='BREAKDOWN');
  const bull=(trendUp?25:0)+(priceUp?15:0)+(oiReady&&Number(contract.oi_change)>0&&selectedType==='CE'?20:0)+(greeksReady&&Number(contract.delta)>0.35?15:0)+(volumeReady?15:0)+(risk<35?10:risk<65?5:0);
  const bear=(trendDown?25:0)+(priceDown?15:0)+(oiReady&&Number(contract.oi_change)>0&&selectedType==='PE'?20:0)+(greeksReady&&Number(contract.delta)<-0.35?15:0)+(volumeReady?15:0)+(risk<35?10:risk<65?5:0);
  const scalpReady=ai.status==='live'&&valid(risk)&&risk<65&&oiReady&&greeksReady&&volumeReady&&decisionPayload?.status==='ready';
  const scalpDecision=decisionPayload;
  const centralScalp=scalpDecision?.tool_contexts?.smart_scalping;
  const scalp=centralScalp?.status==='ready'?centralScalp.signal:'WAIT';
  if(scalpReady)await notifyOnStateChange('scalping',scalp,'AI Smart Scalping',scalp+' • '+selectedStrike+' '+selectedType+' • Score '+(selectedType==='CE'?bull:bear)+'/100',false);
 }
}
import Svg,{Path,Line,Circle,Text as SvgText} from 'react-native-svg';

const THEMES=[
['Black Neon Green','#050A08','#101B15','#39FF14','#F7FFF9','#AFC3B5'],
['Midnight Blue','#071323','#10283B','#00BFFF','#F4FAFF','#AFC4D5'],
['Cyber Purple','#10091B','#241535','#B45CFF','#FBF7FF','#C8B8D8'],
['Graphite Silver','#17191D','#292E35','#C0C0C0','#F5F7FA','#B9C1CB'],
['Emerald Pro','#071810','#102B1D','#00C878','#F2FFF7','#AAC9B7'],
['Royal Gold','#100E0A','#211A10','#FFD700','#FFF9E8','#CFC3A6'],
['Ocean Blue','#071522','#102F43','#00E5FF','#F2FBFF','#B0C9D6'],
['Crimson Pro','#1B090C','#32151B','#FF3B5C','#FFF5F6','#D5B8BE'],
['Arctic White','#F5F8FC','#FFFFFF','#1677FF','#17202A','#526171'],
['Slate Professional','#202A35','#303D4B','#38BDF8','#F3F7FB','#B8C7D5'],
['Sunset Orange','#21100A','#3A2015','#FF8C42','#FFF8F2','#D8B9A5'],
['Rose Gold','#21151A','#38252D','#FFB6C1','#FFF7FA','#D8BBC6'],
['Titanium Blue','#111B2A','#202F43','#6495ED','#F4F7FF','#B7C5DC'],
['Matrix Green','#020B05','#0B1D10','#00FF66','#F2FFF5','#A8CDB2'],
['Deep Ocean Teal','#071B1C','#123334','#00D6C9','#F1FFFE','#AED0CD'],
['AMOLED Black','#000000','#101010','#00E676','#FFFFFF','#B8C4BC'],
['Luxury Champagne','#1B1710','#302719','#F7D794','#FFF9EC','#D5C8AE'],
['Electric Blue','#050B20','#111F42','#2979FF','#F4F7FF','#B7C8E8'],
['Cyber Red','#16070B','#2B1119','#FF1744','#FFF5F7','#D8B9C2'],
['Premium Light','#F7F8F4','#FFFFFF','#00A86B','#17231C','#52645A']
];
const LANGS=['English','मराठी','हिंदी','ગુજરાતી','தமிழ்','తెలుగు'];
const RiskGauge=({fg,muted,score,status,fontFamily='sans-serif',fontScale=1})=>{const valid=Number.isFinite(Number(score))&&status==='live';const value=valid?Math.max(0,Math.min(100,Number(score))):null;const angle=value===null?0:value*1.8-90;return <View style={{alignItems:'center',paddingTop:8,paddingBottom:4}}><Svg width={260} height={155} viewBox="0 0 240 145"><Path d="M 32 120 A 88 88 0 0 1 76 44" stroke="#20C779" strokeWidth="15" fill="none" strokeLinecap="round"/><Path d="M 76 44 A 88 88 0 0 1 164 44" stroke="#F4B942" strokeWidth="15" fill="none" strokeLinecap="round"/><Path d="M 164 44 A 88 88 0 0 1 208 120" stroke="#F05B62" strokeWidth="15" fill="none" strokeLinecap="round"/><Line x1="120" y1="120" x2="120" y2="48" transform={`rotate(${angle} 120 120)`} stroke={fg} strokeWidth="3" strokeLinecap="round"/><Circle cx="120" cy="120" r="7" fill="#00E676"/><SvgText x="120" y="100" fontFamily={fontFamily} fontSize={25*fontScale} fontWeight="bold" fill={fg} textAnchor="middle">{value===null?'--':Math.round(value)}</SvgText><SvgText x="120" y="137" fontFamily={fontFamily} fontSize={9*fontScale} fontWeight="bold" fill={muted} textAnchor="middle">RISK SCORE / 100</SvgText></Svg><View style={{width:'88%',flexDirection:'row',justifyContent:'space-between',marginTop:-2}}><RNText style={{fontFamily,fontSize:10*fontScale,color:'#20C779',fontSize:10,fontWeight:'800'}}>LOW</RNText><RNText style={{fontFamily,fontSize:10*fontScale,color:'#F4B942',fontSize:10,fontWeight:'800'}}>MODERATE</RNText><RNText style={{color:'#F05B62',fontSize:10,fontWeight:'800'}}>HIGH</RNText></View><RNText style={{fontFamily,color:muted,fontSize:10*fontScale,marginTop:10,fontWeight:'700'}}>{valid?String(aiRiskLevel(value))+' RISK • VERIFIED FYERS DATA':'LIVE MARKET DATA PENDING'}</RNText></View>;};
function aiRiskLevel(value){return value>=65?'HIGH':value>=35?'MODERATE':'LOW';}
function perfDateKey(date){const y=date.getFullYear(),m=String(date.getMonth()+1).padStart(2,'0'),d=String(date.getDate()).padStart(2,'0');return y+'-'+m+'-'+d;}
function perfFormatDate(key){const [y,m,d]=String(key).split('-').map(Number);return new Date(y,m-1,d).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});}
const TXT=[
{home:'HOME',chart:'CHART',ai:'AI ANALYSIS',options:'OPTIONS',settings:'SETTINGS',market:'LIVE MARKET',pending:'Connect FYERS to view live prices',sentiment:'MARKET SENTIMENT',support:'SUPPORT & RESISTANCE',indicators:'TECHNICAL INDICATORS',theme:'APP THEME',language:'APP LANGUAGE',notify:'NOTIFICATIONS',finger:'FINGERPRINT LOCK',ro:'READ ONLY  •  ORDER EXECUTION DISABLED'},
{home:'मुख्यपृष्ठ',chart:'चार्ट',ai:'AI विश्लेषण',options:'ऑप्शन्स',settings:'सेटिंग्ज',market:'लाईव्ह मार्केट',pending:'लाईव्ह भावांसाठी FYERS जोडा',sentiment:'मार्केटचा कल',support:'सपोर्ट आणि रेसिस्टन्स',indicators:'टेक्निकल इंडिकेटर्स',theme:'अ‍ॅप थीम',language:'अ‍ॅप भाषा',notify:'नोटिफिकेशन्स',finger:'फिंगरप्रिंट लॉक',ro:'फक्त माहिती  •  ऑर्डर देणे बंद'},
{home:'होम',chart:'चार्ट',ai:'AI विश्लेषण',options:'ऑप्शन्स',settings:'सेटिंग्स',market:'लाइव मार्केट',pending:'लाइव भाव के लिए FYERS जोड़ें',sentiment:'मार्केट रुझान',support:'सपोर्ट और रेसिस्टेंस',indicators:'टेक्निकल इंडिकेटर्स',theme:'ऐप थीम',language:'ऐप भाषा',notify:'नोटिफिकेशन',finger:'फिंगरप्रिंट लॉक',ro:'केवल जानकारी  •  ऑर्डर बंद'}];
export default function App(){
 const livePulse=useRef(new Animated.Value(1)).current;
 useEffect(()=>{const animation=Animated.loop(Animated.sequence([Animated.timing(livePulse,{toValue:0.2,duration:550,useNativeDriver:true}),Animated.timing(livePulse,{toValue:1,duration:550,useNativeDriver:true})]));animation.start();return()=>animation.stop();},[livePulse]);
 const [page,setPage]=useState('home'),[featureSearch,setFeatureSearch]=useState(''),[theme,setTheme]=useState(0),[themeReady,setThemeReady]=useState(false),[lang,setLang]=useState(0),[time,setTime]=useState(new Date()),[notify,setNotify]=useState(false),[finger,setFinger]=useState(false),[selectedFont,setSelectedFont]=useState('Roboto'),[fontScale,setFontScale]=useState(1);
 const pageRef=useRef(page);pageRef.current=page;
 const [appIsActive,setAppIsActive]=useState(AppState.currentState==='active');
 useEffect(()=>{const subscription=AppState.addEventListener('change',state=>setAppIsActive(state==='active'));return()=>subscription.remove();},[]);
 const swipeX=useRef(new Animated.Value(0)).current;
 const swipeResponder=useRef(PanResponder.create({onMoveShouldSetPanResponder:(_,g)=>pageRef.current!=='options'&&Math.abs(g.dx)>32&&Math.abs(g.dx)>Math.abs(g.dy)*1.25,onPanResponderMove:(_,g)=>swipeX.setValue(g.dx),onPanResponderRelease:(_,g)=>{const width=Dimensions.get('window').width,current=MAIN_SWIPE_PAGES.indexOf(pageRef.current),validSwipe=Math.abs(g.dx)>65&&Math.abs(g.dx)>Math.abs(g.dy)*1.25,next=current+(g.dx<0?1:-1);if(validSwipe&&next>=0&&next<MAIN_SWIPE_PAGES.length){const direction=g.dx<0?-1:1;Animated.timing(swipeX,{toValue:direction*width,duration:140,useNativeDriver:true}).start(()=>{const nextPage=MAIN_SWIPE_PAGES[next];pageRef.current=nextPage;setPage(nextPage);swipeX.setValue(-direction*width);Animated.spring(swipeX,{toValue:0,useNativeDriver:true,speed:22,bounciness:4}).start();});}else Animated.spring(swipeX,{toValue:0,useNativeDriver:true,speed:22,bounciness:4}).start();}})).current;
 const [centralDecision,setCentralDecision]=useState(null);
 const [centralDecisionError,setCentralDecisionError]=useState('Waiting for Central Engine inputs.');
 const [smartScalpDecision,setSmartScalpDecision]=useState(null);
 const [scandleDecision,setScandleDecision]=useState(null);
 const [scandleEntryTimeframe,setScandleEntryTimeframe]=useState('1');
 const [smartScalpTimeframes,setSmartScalpTimeframes]=useState(null);
 const [smartScalpTimeframeStatus,setSmartScalpTimeframeStatus]=useState({});
 const [optionChainReceivedAt,setOptionChainReceivedAt]=useState(0);
 const [notifyPrefs,setNotifyPrefs]=useState({trade:true,breakout:true,option:true,levels:true,sentiment:true,scalping:true}),[notifySound,setNotifySound]=useState(true),[notifyVibration,setNotifyVibration]=useState(true);
 const [selectedIndex,setSelectedIndex]=useState('NIFTY');
 const [indexCalculationEnabled,setIndexCalculationEnabled]=useState({NIFTY:true,BANKNIFTY:true,FINNIFTY:true,SENSEX:true});
 const [indexCalculationReady,setIndexCalculationReady]=useState(false);
 useEffect(()=>{let active=true;(async()=>{try{const saved=await SecureStore.getItemAsync('vgrow_index_calculation_control_v1');if(active&&saved){const parsed=JSON.parse(saved);setIndexCalculationEnabled(previous=>Object.fromEntries(Object.keys(previous).map(key=>[key,parsed?.[key]!==false])));}}catch(e){}finally{if(active)setIndexCalculationReady(true);}})();return()=>{active=false};},[]);
 const toggleIndexCalculation=(index,enabled)=>{setIndexCalculationEnabled(previous=>{const next={...previous,[index]:enabled};SecureStore.setItemAsync('vgrow_index_calculation_control_v1',JSON.stringify(next)).catch(()=>{});return next;});};
 const [indexSubscriptionEnabled,setIndexSubscriptionEnabled]=useState({NIFTY:true,BANKNIFTY:true,FINNIFTY:true,SENSEX:true});
 const [indexSubscriptionReady,setIndexSubscriptionReady]=useState(false);
 const indexSubscriptionRef=useRef(indexSubscriptionEnabled);
 indexSubscriptionRef.current=indexSubscriptionEnabled;
 const marketSocketRef=useRef(null);
 useEffect(()=>{let active=true;(async()=>{try{const saved=await SecureStore.getItemAsync('vgrow_index_subscription_control_v1');if(active&&saved){const parsed=JSON.parse(saved);setIndexSubscriptionEnabled(previous=>({...previous,NIFTY:true,BANKNIFTY:parsed?.BANKNIFTY!==false,FINNIFTY:parsed?.FINNIFTY!==false,SENSEX:parsed?.SENSEX!==false}));}}catch(e){}finally{if(active)setIndexSubscriptionReady(true);}})();return()=>{active=false};},[]);
 const sendIndexSubscriptions=(settings)=>{const socket=marketSocketRef.current;if(!socket||socket.readyState!==WebSocket.OPEN)return;const symbols=['NSE:NIFTY50-INDEX'];if(settings.BANKNIFTY!==false)symbols.push('NSE:NIFTYBANK-INDEX');if(settings.FINNIFTY!==false)symbols.push('NSE:FINNIFTY-INDEX');if(settings.SENSEX!==false)symbols.push('BSE:SENSEX-INDEX');try{socket.send(JSON.stringify({type:'subscription_update',symbols}));}catch(e){}};
 const toggleIndexSubscription=(index,enabled)=>{if(index==='NIFTY')return;setIndexSubscriptionEnabled(previous=>{const next={...previous,[index]:enabled,NIFTY:true};indexSubscriptionRef.current=next;SecureStore.setItemAsync('vgrow_index_subscription_control_v1',JSON.stringify(next)).catch(()=>{});sendIndexSubscriptions(next);if(!enabled){const names={BANKNIFTY:'BANK NIFTY',FINNIFTY:'FINNIFTY',SENSEX:'SENSEX'};const name=names[index];if(name){delete latestStreamTicks.current[name];setMarketQuotes(current=>{const updated={...current};delete updated[name];return updated;});}}return next;});};
 const [marketQuotes,setMarketQuotes]=useState({});
 const [optionChain,setOptionChain]=useState(null),[optionSectionTab,setOptionSectionTab]=useState('chain'),[optionAdvancedExpanded,setOptionAdvancedExpanded]=useState(false);
 const [strikePulseLots,setStrikePulseLots]=useState(1),[strikePulseMove,setStrikePulseMove]=useState('100'),[strikePulseHours,setStrikePulseHours]=useState('3'),[strikePulseDeltaIV,setStrikePulseDeltaIV]=useState('0');
 const [strikePulseSide,setStrikePulseSide]=useState('CE'),[strikePulseSelected,setStrikePulseSelected]=useState(null);
 const [optionChainStatus,setOptionChainStatus]=useState('connecting');
 const [optionAuthRequired,setOptionAuthRequired]=useState(false);
 const [fyersAuthStatus,setFyersAuthStatus]=useState({main:'checking',option:'checking'});
 const [optionStreamStatus,setOptionStreamStatus]=useState('connecting');
 const optionTickCache=useRef({});
 const [optionSignalHistory,setOptionSignalHistory]=useState([]);
 const [optionSnapshotHistory,setOptionSnapshotHistory]=useState([]);
 const [scalpStrike,setScalpStrike]=useState(null);
 const [scalpType,setScalpType]=useState('CE');
 const [scalpChainTab,setScalpChainTab]=useState('LTP');
 const [performanceRecords,setPerformanceRecords]=useState([]);
 const [performanceLoaded,setPerformanceLoaded]=useState(false);
 const [performanceDate,setPerformanceDate]=useState(perfDateKey(new Date()));
 const [performanceMonth,setPerformanceMonth]=useState(new Date());
 const [performanceLastCandle,setPerformanceLastCandle]=useState('');
 const optionSymbols={'NIFTY':'NSE:NIFTY50-INDEX','BANKNIFTY':'NSE:NIFTYBANK-INDEX','FINNIFTY':'NSE:FINNIFTY-INDEX','SENSEX':'BSE:SENSEX-INDEX'};
 const optionUnderlying=optionSymbols[selectedIndex];
 const optionRows=optionChain?.options_chain||[];
 const optionSummary=optionChain?.summary||{};
 const optionQuoteName=selectedIndex==='NIFTY'?'NIFTY 50':selectedIndex==='BANKNIFTY'?'BANK NIFTY':selectedIndex;
 const optionSpot=Number(optionChain?.underlying_value)>0?Number(optionChain.underlying_value):(Number(marketQuotes?.[optionQuoteName]?.last_price)>0?Number(marketQuotes[optionQuoteName].last_price):null);
 const optionExpiry=optionChain?.expiry_data?.[0]?.date||optionChain?.expiry_data?.[0]?.expiry||'--';
 const optionAtm=useMemo(()=>optionSpot&&optionRows.length?optionRows.reduce((best,row)=>Math.abs(Number(row.strike_price)-optionSpot)<Math.abs(Number(best)-optionSpot)?Number(row.strike_price):best,Number(optionRows[0].strike_price)):null,[optionSpot,optionRows]);
 const optionNearbyAll=useMemo(()=>[...new Set(optionRows.filter(x=>Number(x.strike_price)>0&&['CE','PE'].includes(x.option_type)).map(x=>Number(x.strike_price)))].sort((x,y)=>x-y),[optionRows]);
 const optionAtmIndex=optionNearbyAll.findIndex(x=>Number(x)===Number(optionAtm));
 const optionNearby=useMemo(()=>optionAtmIndex>=0?optionNearbyAll.slice(Math.max(0,optionAtmIndex-5),optionAtmIndex+6):optionNearbyAll.slice(0,11),[optionNearbyAll,optionAtmIndex]);
 const optionFmt=(v,d=0)=>v===null||v===undefined?'--':Number(v).toLocaleString('en-IN',{maximumFractionDigits:d});
 const optionCallOI=Number(optionSummary.call_oi)||0,optionPutOI=Number(optionSummary.put_oi)||0;
 const optionTotalOI=optionCallOI+optionPutOI;
 const optionPcr=optionSummary.pcr!==null&&optionSummary.pcr!==undefined&&Number.isFinite(Number(optionSummary.pcr))&&Number(optionSummary.pcr)>=0?Number(optionSummary.pcr):null;
 const optionSentiment=optionPcr===null?'PENDING':optionPcr>=1.2?'BULLISH (PCR)':optionPcr<=0.8?'BEARISH (PCR)':'NEUTRAL (PCR)';
 const optionDominance=optionCallOI===0&&optionPutOI===0?'--':optionPutOI>optionCallOI?'PE OI DOMINANT':optionCallOI>optionPutOI?'CE OI DOMINANT':'BALANCED';
 const optionRowByContract=useMemo(()=>{const map=new Map();optionRows.forEach(row=>map.set(Number(row.strike_price)+'|'+String(row.option_type||'').toUpperCase(),row));return map;},[optionRows]);
 const scalpContract=optionRowByContract.get(Number(scalpStrike)+'|'+String(scalpType||'').toUpperCase())||null;
 const optionLiveReady=optionChainStatus==='live'&&optionRows.length>0&&Number(optionSpot)>0;
 const optionValidRows=useMemo(()=>optionRows.filter(x=>Number(x.strike_price)>0&&['CE','PE'].includes(x.option_type)),[optionRows]);
 const optionLotSize=optionChain?.lot_size??optionChain?.expiry_data?.[0]?.lot_size??optionRows.find(x=>x.lot_size)?.lot_size??null;
 const strikePulseResult=useMemo(()=>buildStrikePulse({rows:optionValidRows,spot:optionSpot,atm:optionAtm,expiry:optionExpiry,selectedIndex,lots:strikePulseLots,targetMove:strikePulseMove,hours:strikePulseHours,deltaIV:strikePulseDeltaIV,lotSizeOverride:optionLotSize}),[optionValidRows,optionSpot,optionAtm,optionExpiry,selectedIndex,strikePulseLots,strikePulseMove,strikePulseHours,strikePulseDeltaIV,optionLotSize]);
 const optionGreeksRows=useMemo(()=>buildOptionGreeks({rows:optionValidRows,spot:optionSpot,expiry:optionExpiry}),[optionValidRows,optionSpot,optionExpiry]);
 const optionGreeksByContract=useMemo(()=>{const map=new Map();optionGreeksRows.forEach(row=>map.set(Number(row.strike_price)+'|'+String(row.option_type||'').toUpperCase(),row));return map;},[optionGreeksRows]);
 const optionCalls=useMemo(()=>optionValidRows.filter(x=>x.option_type==='CE'),[optionValidRows]),optionPuts=useMemo(()=>optionValidRows.filter(x=>x.option_type==='PE'),[optionValidRows]);
 const oiRank=(rows)=>[...rows].filter(x=>Number(x.oi)>0).sort((a,b)=>Number(b.oi)-Number(a.oi));
 const callOiRank=oiRank(optionCalls),putOiRank=oiRank(optionPuts);
 const callWall=callOiRank[0]||null,putWall=putOiRank[0]||null;
 const callWall2=callOiRank[1]||null,putWall2=putOiRank[1]||null;
 const atmCall=optionAtm===null?null:optionCalls.find(x=>Number(x.strike_price)===Number(optionAtm));
 const atmPut=optionAtm===null?null:optionPuts.find(x=>Number(x.strike_price)===Number(optionAtm));
 const greekRows=[atmCall,atmPut].filter(x=>x);
 const greekValue=(key)=>{const vals=greekRows.map(x=>Number(x[key])).filter(Number.isFinite);return vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:null;};
 const greekReady=(key)=>greekRows.length===2&&greekRows.every(x=>x[key]!==null&&x[key]!==undefined&&Number.isFinite(Number(x[key])));
 const optionIv=greekReady('iv')?greekValue('iv'):null;
 const optionDelta=atmCall?.delta!==null&&atmCall?.delta!==undefined&&Number.isFinite(Number(atmCall.delta))?Number(atmCall.delta):null;
 const optionGamma=greekReady('gamma')?greekValue('gamma'):null;
 const optionTheta=greekReady('theta')?greekValue('theta'):null;
 const optionVega=greekReady('vega')?greekValue('vega'):null;
 // AI STRIKE derives picks only from the existing read-only option-chain snapshot.
 const aiStrikeScore=(row,rows)=>{
  const num=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value))?Number(value):null;
  const ltp=num(row.ltp),oi=num(row.oi),volume=num(row.volume),delta=num(row.delta),gamma=num(row.gamma),theta=num(row.theta),bid=num(row.bid),ask=num(row.ask);
  if(ltp===null||ltp<=0||oi===null||oi<=0||volume===null||volume<=0)return null;
  const parts=[];
  if(delta!==null){const absDelta=Math.abs(delta);parts.push({score:Math.max(0,35-Math.abs(absDelta-0.625)*140),weight:35});}
  const gammaValues=rows.map(x=>num(x.gamma)).filter(x=>x!==null&&x>=0);
  const maxGamma=gammaValues.length?Math.max(...gammaValues):null;
  if(gamma!==null&&maxGamma!==null&&maxGamma>0)parts.push({score:30*Math.max(0,gamma)/maxGamma,weight:30});
  if(theta!==null)parts.push({score:Math.max(0,20-Math.abs(theta)*2),weight:20});
  const spread=bid!==null&&ask!==null&&bid>0&&ask>=bid?ask-bid:null;
  const spreadScore=spread===null?null:Math.max(0,15*(1-Math.min(1,spread/Math.max(0.15,ltp*0.02))));
  const oiMax=Math.max(0,...rows.map(x=>num(x.oi)||0));
  if(spreadScore!==null&&oiMax>0)parts.push({score:spreadScore*(0.5+0.5*Math.min(1,oi/oiMax)),weight:15});
  const availableWeight=parts.reduce((sum,p)=>sum+p.weight,0);
  const score=availableWeight?Math.round(parts.reduce((sum,p)=>sum+p.score,0)/availableWeight*100):null;
  const move=row.option_type==='CE'?25:-25;
  const gain=delta!==null&&gamma!==null&&theta!==null?delta*move+0.5*gamma*move*move+theta*(5/60):null;
  return {row,score,gain,roi:gain===null?null:gain/ltp*100,greeksStatus:delta!==null&&gamma!==null&&theta!==null?'complete':'partial',distance:Math.abs(Number(row.strike_price)-Number(optionSpot||row.strike_price))};
 };
 const aiStrikeCandidates=(type)=>optionValidRows.filter(x=>x.option_type===type).map(x=>aiStrikeScore(x,optionValidRows.filter(y=>y.option_type===type))).filter(Boolean).sort((a,b)=>(b.score??-1)-(a.score??-1)||a.distance-b.distance);
 const aiStrikeCE=aiStrikeCandidates('CE')[0]||null,aiStrikePE=aiStrikeCandidates('PE')[0]||null;
 const aiStrikeReady=optionChainStatus==='live'&&!!aiStrikeCE&&!!aiStrikePE;

 const straddle=Number(atmCall?.ltp)>0&&Number(atmPut?.ltp)>0?Number(atmCall.ltp)+Number(atmPut.ltp):null;
 const verdictBias=String(aiAnalysis?.market_bias||'').toUpperCase();
 const verdictBiasReady=['BULLISH','BEARISH','SIDEWAYS'].includes(verdictBias);
 const optionVerdictReady=optionLiveReady&&optionPcr!==null&&verdictBiasReady;
 const pcrVerdict=optionPcr===null?'PENDING':optionPcr>=1.1?'BULLISH':optionPcr<=0.9?'BEARISH':'SIDEWAYS';
 const optionVerdict=optionVerdictReady?(verdictBias==='SIDEWAYS'||pcrVerdict==='SIDEWAYS'||verdictBias!==pcrVerdict?'SIDEWAYS':verdictBias):'PENDING';
 const optionVerdictConfidence=optionVerdictReady?Math.round(Math.min(90,55+Math.min(20,Math.abs(optionPcr-1)*50)+(verdictBias===pcrVerdict?10:0))):null;
  const oiSignal=(row)=>{if(!row)return 'PENDING';const signals=centralDecision?.tool_contexts?.option_chain?.contract_signals||[];const match=signals.find(x=>Number(x.strike_price)===Number(row.strike_price)&&x.option_type===row.option_type);return match?.signal||'PENDING';};
 const optionBreakout=centralDecision?.tool_contexts?.breakout_detection?.status||'PENDING';
 const optionHistoryLatest=optionSignalHistory[0]||null;
 const scalpGreeks=['delta','gamma','theta','vega','iv'].every(k=>scalpContract?.[k]!==null&&scalpContract?.[k]!==undefined&&Number.isFinite(Number(scalpContract[k])));


 const [quoteStatus,setQuoteStatus]=useState('connecting');
 const [streamStatus,setStreamStatus]=useState('connecting');
 const [webSocketEnabled,setWebSocketEnabled]=useState(true);
 const latestStreamTicks=useRef({});
 useEffect(()=>{let active=true;(async()=>{try{const saved=await SecureStore.getItemAsync('vgrow_websocket_enabled_v1');if(active&&saved==='off'){setWebSocketEnabled(false);setStreamStatus('off');}}catch(e){}})();return()=>{active=false};},[]);
 const toggleWebSocket=enabled=>{setWebSocketEnabled(enabled);setStreamStatus(enabled?'connecting':'off');SecureStore.setItemAsync('vgrow_websocket_enabled_v1',enabled?'on':'off').catch(()=>{});};
 const [latestCentralTick,setLatestCentralTick]=useState(null);
 const lastCentralTickSentAt=useRef(0);
 const [analysisResolution,setAnalysisResolution]=useState('5');
 const [selectedChartCandleIndex,setSelectedChartCandleIndex]=useState(null);
 const [marketAnalysis,setMarketAnalysis]=useState(null);
 const [analysisStatus,setAnalysisStatus]=useState('connecting');

 const analysisSymbols={'NIFTY':'NSE:NIFTY50-INDEX','BANKNIFTY':'NSE:NIFTYBANK-INDEX','FINNIFTY':'NSE:FINNIFTY-INDEX','SENSEX':'BSE:SENSEX-INDEX'};
 const analysisSymbol=analysisSymbols[selectedIndex];
 const selectedIndexCalculationEnabled=indexCalculationReady&&indexCalculationEnabled[selectedIndex]!==false;
 const analysisIndicators=(marketAnalysis?.shared_indicators&&Object.keys(marketAnalysis.shared_indicators).length>0)?marketAnalysis.shared_indicators:(marketAnalysis?.indicators||{});
 const showMetric=(value,digits=2)=>value===null||value===undefined?'--':typeof value==='number'?value.toFixed(digits):String(value);
 const aiAnalysis=marketAnalysis?.ai_analysis||{};
 const aiReady=analysisStatus==='live'&&aiAnalysis.status==='live';
 const scandleProbability=scandleDecision?.next_5m_probability||null;
 const nextCandleBull=scandleProbability?.status==='READY'&&Number.isFinite(Number(scandleProbability.green_probability))?Number(scandleProbability.green_probability):null;
 const nextCandleBear=scandleProbability?.status==='READY'&&Number.isFinite(Number(scandleProbability.red_probability))?Number(scandleProbability.red_probability):null;
 const nextCandleConfidence=null;
 const riskScore=aiReady&&aiAnalysis.risk_score!==null&&aiAnalysis.risk_score!==undefined&&Number.isFinite(Number(aiAnalysis.risk_score))?Math.max(0,Math.min(100,Number(aiAnalysis.risk_score))):null;
 const riskLevel=riskScore===null?'Awaiting data':aiRiskLevel(riskScore);
 const scalpCandles=marketAnalysis?.candles||[];
 const radarCandles5m=Array.isArray(smartScalpTimeframes?.['5'])&&smartScalpTimeframes['5'].length?smartScalpTimeframes['5']:(analysisResolution==='5'?scalpCandles:[]);
 const breakoutIntelligence=useMemo(()=>selectedIndexCalculationEnabled?analyzeBreakout({candles:radarCandles5m,indicators:analysisIndicators,optionChain,marketBias:aiAnalysis.market_bias}):{label:'CALCULATIONS OFF'},[selectedIndexCalculationEnabled,radarCandles5m,analysisIndicators,optionChain,aiAnalysis.market_bias]);
  const breakoutRadar=useMemo(()=>selectedIndexCalculationEnabled?buildBreakoutRadar({indicators:analysisIndicators,optionChain:optionChain?{...optionChain,status:optionChainStatus}:null,optionChainStatus,breakout:{...breakoutIntelligence,candles:radarCandles5m},centralDecision}):{axes:[]},[selectedIndexCalculationEnabled,analysisIndicators,optionChain,optionChainStatus,breakoutIntelligence,radarCandles5m,centralDecision]);
  const radarCenter=110,radarRadius=78;
  const radarCoords=useMemo(()=>breakoutRadar.axes.map((axis,i)=>{const angle=(-90+i*60)*Math.PI/180,r=radarRadius*(axis.value===null?0:axis.value/100);return {x:radarCenter+Math.cos(angle)*r,y:radarCenter+Math.sin(angle)*r};}),[breakoutRadar.axes]);
  const radarPolygonPath=useMemo(()=>radarCoords.map((p,i)=>(i?'L':'M')+p.x.toFixed(1)+' '+p.y.toFixed(1)).join(' ')+' Z',[radarCoords]);
  const radarGridPaths=useMemo(()=>[25,50,75,100].map(level=>Array.from({length:6},(_,i)=>{const angle=(-90+i*60)*Math.PI/180,r=radarRadius*level/100;return {x:radarCenter+Math.cos(angle)*r,y:radarCenter+Math.sin(angle)*r};}).map((p,i)=>(i?'L':'M')+p.x.toFixed(1)+' '+p.y.toFixed(1)).join(' ')+' Z'),[]);
 useEffect(()=>{let active=true;if(!selectedIndexCalculationEnabled||!optionChain){setSmartScalpDecision(null);return()=>{active=false;};}fetch("https://fyers-smart-ai-1.onrender.com/smart-scalping/decision",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({timeframes:smartScalpTimeframes||{},market_bias:aiAnalysis.market_bias,risk_score:riskScore,option_chain:{...optionChain,status:optionChainStatus},spot:optionSpot,option_chain_age_seconds:optionChainReceivedAt?Math.max(0,(Date.now()-optionChainReceivedAt)/1000):null,central_decision:centralDecision})}).then(response=>{if(!response.ok)throw new Error("Scalping decision HTTP "+response.status);return response.json();}).then(data=>{if(active)setSmartScalpDecision(data);}).catch(error=>{if(active)setSmartScalpDecision({status:"pending",signal:"WAIT",reasons:[String(error?.message||"Scalping decision service unavailable.")]});});return()=>{active=false;};},[selectedIndexCalculationEnabled,smartScalpTimeframes,optionChain,optionSpot,optionChainReceivedAt,aiAnalysis.market_bias,riskScore,centralDecision]);
 useEffect(()=>{let active=true;if(!selectedIndexCalculationEnabled){setScandleDecision(null);return()=>{active=false;};}const run=async()=>{const tf=smartScalpTimeframes||{};const five=Array.isArray(tf['5'])&&tf['5'].length?tf['5']:(analysisResolution==='5'&&Array.isArray(marketAnalysis?.candles)?marketAnalysis.candles:[]);const entry=scandleEntryTimeframe==='5'?five:tf[scandleEntryTimeframe];if(!Array.isArray(five)||five.length<30||!Array.isArray(entry)||entry.length<22){if(active)setScandleDecision(null);return;}const last=five[five.length-1];const chainRows=optionChain?.options_chain||[];const spot=Number(optionChain?.underlying_value);const atm=Number.isFinite(spot)&&chainRows.length?chainRows.reduce((best,row)=>Math.abs(Number(row.strike_price)-spot)<Math.abs(Number(best.strike_price)-spot)?row:best,chainRows[0])?.strike_price:null;const atmCall=chainRows.find(row=>Number(row.strike_price)===Number(atm)&&row.option_type==='CE');const atmPut=chainRows.find(row=>Number(row.strike_price)===Number(atm)&&row.option_type==='PE');const body={entry_timeframe:scandleEntryTimeframe,timeframes:{'1':tf['1'],'5':five},index_entry:last?.close,verdict_inputs:{price_trend:{candles:five,supertrend:analysisIndicators.supertrend_direction||null},option_chain:{pcr:optionChain?.summary?.pcr,atm_call_unwinding:atmCall&&Number.isFinite(Number(atmCall.oi_change))?Number(atmCall.oi_change)<0:null,atm_put_unwinding:atmPut&&Number.isFinite(Number(atmPut.oi_change))?Number(atmPut.oi_change)<0:null},momentum:{candles:five},breadth:{}},probability_candle:last,probability_history:five.slice(0,-1),probability_indicators:{}};try{const response=await fetch('https://fyers-smart-ai-1.onrender.com/scandle-engine/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error('SCandle calculation unavailable');if(active)setScandleDecision(data);}catch(e){if(active)setScandleDecision({status:'PENDING',message:'Calculation service unavailable'});}};run();return()=>{active=false};},[selectedIndexCalculationEnabled,smartScalpTimeframes,scandleEntryTimeframe,analysisResolution,marketAnalysis?.candles]); // Reuse already-loaded 5m chart candles when duplicate 5m snapshot is skipped.
 const scalpLast=scalpCandles[scalpCandles.length-1]||null;
 const scalpPrev=scalpCandles[scalpCandles.length-2]||null;
 const optionTrend=aiReady&&centralDecision?.tool_contexts?.trend_detection?.status==='ready'?centralDecision.tool_contexts.trend_detection.signal:null;
 const optionTrendStrength=aiReady&&Number.isFinite(Number(analysisIndicators.rsi14))?Math.round(Math.min(100,Math.abs(Number(analysisIndicators.rsi14)-50)*2)):null;
 const optionBullTrap=optionBreakout==='BREAKOUT'&&scalpCandles.length>=2&&Number(scalpLast?.close)<Number(scalpPrev?.high)?'POSSIBLE BULL TRAP':'NO CONFIRMED TRAP';
 const optionBearTrap=optionBreakout==='BREAKDOWN'&&scalpCandles.length>=2&&Number(scalpLast?.close)>Number(scalpPrev?.low)?'POSSIBLE BEAR TRAP':'NO CONFIRMED TRAP';
 const scalpSpot=Number(scalpLast?.close);
 const scalpRelVolume=scalpCandles.length>=21&&Number(scalpLast?.volume)>0?(Number(scalpLast.volume)/(scalpCandles.slice(-21,-1).reduce((sum,c)=>sum+Number(c.volume||0),0)/20||1)):null;
 const scalpTrendUp=Number(analysisIndicators.ema20)>Number(analysisIndicators.ema50)&&Number(analysisIndicators.rsi14)>=52&&Number(analysisIndicators.macd)>Number(analysisIndicators.macd_signal)&&Number(analysisIndicators.vwap)>0&&scalpSpot>=Number(analysisIndicators.vwap);
 const scalpTrendDown=Number(analysisIndicators.ema20)<Number(analysisIndicators.ema50)&&Number(analysisIndicators.rsi14)<=48&&Number(analysisIndicators.macd)<Number(analysisIndicators.macd_signal)&&Number(analysisIndicators.vwap)>0&&scalpSpot<=Number(analysisIndicators.vwap);
 const scalpOiReady=scalpContract?.oi!==null&&scalpContract?.oi!==undefined&&scalpContract?.oi_change!==null&&scalpContract?.oi_change!==undefined;
 const scalpVolumeReady=Number(scalpContract?.volume)>0&&scalpRelVolume!==null&&scalpRelVolume>=1;
 const scalpCandleBull=!!(scalpLast&&Number(scalpLast.close)>Number(scalpLast.open));
 const scalpCandleBear=!!(scalpLast&&Number(scalpLast.close)<Number(scalpLast.open));
 const scalpRecent=scalpCandles.slice(-11,-1);
 const scalpRecentHigh=scalpRecent.length?Math.max(...scalpRecent.map(x=>Number(x.high)||0)):null;
 const scalpRecentLow=scalpRecent.length?Math.min(...scalpRecent.map(x=>Number(x.low)||Infinity)):null;
 const scalpBreakoutUp=scalpRecentHigh!==null&&scalpSpot>scalpRecentHigh&&scalpRelVolume!==null&&scalpRelVolume>=1.2&&scalpCandleBull;
 const scalpBreakoutDown=scalpRecentLow!==null&&scalpSpot<scalpRecentLow&&scalpRelVolume!==null&&scalpRelVolume>=1.2&&scalpCandleBear;
 const scalpRsi=Number(analysisIndicators.rsi14);
 const scalpVwap=Number(analysisIndicators.vwap);
 const scalpVwapReclaimUp=!!(scalpPrev&&Number(scalpPrev.close)<=scalpVwap&&scalpSpot>scalpVwap&&scalpRsi>50&&scalpCandleBull);
 const scalpVwapReclaimDown=!!(scalpPrev&&Number(scalpPrev.close)>=scalpVwap&&scalpSpot<scalpVwap&&scalpRsi<50&&scalpCandleBear);
 const scalpRangeLow=scalpRecentLow>0&&scalpSpot<=scalpRecentLow*1.0025&&scalpRsi<=35&&scalpCandleBull;
 const scalpRangeHigh=scalpRecentHigh>0&&scalpSpot>=scalpRecentHigh*0.9975&&scalpRsi>=65&&scalpCandleBear;
 const scalpTrueRanges=scalpCandles.slice(-15).map((x,i,a)=>{const prev=a[i-1];const h=Number(x.high),l=Number(x.low),pc=prev?Number(prev.close):Number(x.close);return Math.max(0,h-l,Math.abs(h-pc),Math.abs(l-pc));}).filter(Number.isFinite);
 const scalpAtr=scalpTrueRanges.length?scalpTrueRanges.reduce((a,b)=>a+b,0)/scalpTrueRanges.length:null;
 const scalpBullSetups=[scalpTrendUp?'EMA/VWAP Momentum':null,scalpBreakoutUp?'Volume Breakout':null,scalpVwapReclaimUp?'VWAP Reclaim':null,scalpRangeLow?'Range Reversal':null].filter(Boolean);
 const scalpBearSetups=[scalpTrendDown?'EMA/VWAP Momentum':null,scalpBreakoutDown?'Volume Breakdown':null,scalpVwapReclaimDown?'VWAP Reclaim':null,scalpRangeHigh?'Range Reversal':null].filter(Boolean);
 const scalpDirection=scalpBullSetups.length>scalpBearSetups.length?'BULLISH':scalpBearSetups.length>scalpBullSetups.length?'BEARISH':'NEUTRAL';
 const scalpSelectedStrategy=scalpDirection==='BULLISH'?scalpBullSetups[0]||'No setup':scalpDirection==='BEARISH'?scalpBearSetups[0]||'No setup':'No confirmed setup';
 const scalpMarketCondition=scalpTrendUp?'Bullish Trend':scalpTrendDown?'Bearish Trend':scalpBreakoutUp?'Bullish Breakout':scalpBreakoutDown?'Bearish Breakout':scalpRangeLow||scalpRangeHigh?'Range Reversal':'Sideways / Unclear';
 const scalpOiConfirmation=scalpOiReady&&Number(scalpContract?.oi_change)>0;
 const scalpGreekConfirmation=scalpGreeks&&(scalpDirection==='BULLISH'?Number(scalpContract?.delta)>0.35:scalpDirection==='BEARISH'?Number(scalpContract?.delta)<-0.35:false);
 const scalpScore=Math.min(100,(scalpDirection==='BULLISH'?scalpBullSetups.length:scalpDirection==='BEARISH'?scalpBearSetups.length:0)*20+(scalpVolumeReady?15:0)+(scalpOiConfirmation?10:0)+(scalpGreekConfirmation?15:0)+(riskScore!==null&&riskScore<35?10:riskScore!==null&&riskScore<65?5:0));
 const scalpBullScore=scalpDirection==='BULLISH'?scalpScore:0;
 const scalpBearScore=scalpDirection==='BEARISH'?scalpScore:0;
 const scalpDataReady=aiReady&&optionChainStatus==='live'&&!!scalpContract&&Number(scalpContract.ltp)>0&&scalpOiReady&&scalpVolumeReady&&scalpGreeks&&Number.isFinite(scalpSpot)&&scalpSpot>0&&riskScore!==null&&riskScore<65&&scalpAtr!==null&&scalpAtr>0;
 const scalpDesiredType=scalpDirection==='BULLISH'?'CE':scalpDirection==='BEARISH'?'PE':null;
 const centralScalpContext=centralDecision?.tool_contexts?.smart_scalping;
 const scalpSignal=centralScalpContext?.status==='ready'&&['BUY CE','BUY PE'].includes(centralScalpContext.signal)?centralScalpContext.signal:'WAIT';
 const scalpSignalReason=centralScalpContext?.status==='ready'&&scalpSignal!=='WAIT'?'Central Engine confirmed '+scalpSignal+' using the existing adaptive strategy and option inputs.':!scalpDataReady?(riskScore!==null&&riskScore>=65?'Market risk is too high.':'Waiting for valid live candles, selected option, OI, Greeks, volume and ATR data.'):'Waiting for Central Engine confirmation; no independent scalping signal is issued.';
 const scalpIndexEntry=scalpSpot>0?scalpSpot:null;
 const scalpIndexStop=scalpSignal==='BUY CE'?scalpSpot-scalpAtr:scalpSignal==='BUY PE'?scalpSpot+scalpAtr:null;
 const scalpIndexTarget=scalpSignal==='BUY CE'?scalpSpot+scalpAtr*1.5:scalpSignal==='BUY PE'?scalpSpot-scalpAtr*1.5:null;
 const scalpPremiumEntry=Number(scalpContract?.ltp)>0?Number(scalpContract.ltp):null;
 const scalpPremiumStop=scalpPremiumEntry!==null&&scalpSignal!=='WAIT'?Math.max(0,scalpPremiumEntry*0.8):null;
 const scalpPremiumTarget=scalpPremiumEntry!==null&&scalpSignal!=='WAIT'?scalpPremiumEntry*1.3:null;
 const riskCandles=marketAnalysis?.candles||[];
 const currentPrice=Number(riskCandles[riskCandles.length-1]?.close);
 const emaSpread=Number.isFinite(currentPrice)&&currentPrice>0&&Number.isFinite(Number(analysisIndicators.ema20))&&Number.isFinite(Number(analysisIndicators.ema50))?Math.abs(Number(analysisIndicators.ema20)-Number(analysisIndicators.ema50))/currentPrice*100:null;
 const trendStability=emaSpread===null?null:Math.max(0,Math.min(100,Math.round(100-emaSpread*200)));
 const momentumScore=aiReady&&Number.isFinite(Number(analysisIndicators.rsi14))?Math.round(Math.min(100,Math.abs(Number(analysisIndicators.rsi14)-50)*2)):null;
 const aiValue=(value)=>value===undefined||value===null?'--':String(value);
 const breadthQuotes=Object.values(marketQuotes||{}).reduce((stats,q)=>{if(q&&Number.isFinite(Number(q.change_percent))){stats.length++;const change=Number(q.change_percent);if(change>0)stats.up++;else if(change<0)stats.down++;}return stats;},{length:0,up:0,down:0});
 const breadthUp=breadthQuotes.up;
 const breadthDown=breadthQuotes.down;
 const sentimentBull=breadthQuotes.length?Math.round(breadthUp/breadthQuotes.length*100):0;
 const sentimentBear=breadthQuotes.length?Math.round(breadthDown/breadthQuotes.length*100):0;
 const sentimentReady=quoteStatus==='live'&&breadthQuotes.length>0;
 const sentimentLabel=quoteStatus!=='live'||!breadthQuotes.length?'WAITING':sentimentBull>=60?'BULLISH':sentimentBear>=60?'BEARISH':'NEUTRAL';
 const centralSentimentLabel=centralDecision?.tool_contexts?.market_sentiment?.label||sentimentLabel;
 const centralBreakoutStatus=centralDecision?.tool_contexts?.breakout_detection?.status||aiAnalysis.breakout_status;
 const breakoutDisplayLabel=centralDecision?.status==="ready"&&centralDecision?.tool_contexts?.breakout_detection?.status?centralBreakoutStatus:breakoutIntelligence.label;
 const centralSupport=centralDecision?.tool_contexts?.support_resistance?.support??analysisIndicators.support;
 const centralResistance=centralDecision?.tool_contexts?.support_resistance?.resistance??analysisIndicators.resistance;
 const centralRiskScore=centralDecision?.tool_contexts?.risk_meter?.score??riskScore;
  const centralMarketVerdict=centralDecision?.tool_contexts?.ai_market_verdict||null;
  const verdictPillars=centralMarketVerdict?.pillars||{};
  const verdictScore=centralMarketVerdict?.score;
  const verdictColor=centralMarketVerdict?.direction==='BULLISH'?'#20C779':centralMarketVerdict?.direction==='BEARISH'?'#F06B72':accent;
  const verdictPill=(label,item)=>({label,score:item?.score,labelText:item?.label||'PENDING',color:item?.label==='BULLISH'||item?.label==='ABOVE'||item?.label==='BULLISH SYNC'||item?.label==='BEAR TRAP BOUNCE'?'#20C779':item?.label==='BEARISH'||item?.label==='BELOW'||item?.label==='BEARISH SYNC'||item?.label==='BULL TRAP ALERT'?'#F06B72':'#F4B942'});
  const centralBreakoutRadar=centralDecision?.tool_contexts?.breakout_radar||null;
  const radarDisplayStatus=breakoutRadar?.status==='active'?'active':breakoutRadar?.status==='checked'?'checked':'pending';
  const radarSignals=breakoutRadar?.signals||[];
  const radarActiveSignal=breakoutRadar?.active_signal||null;
  const radarTradeOpportunity=breakoutRadar?.trade_opportunity||null;
  const centralLiquidity=centralDecision?.tool_contexts?.liquidity||null;
  const liquidityStrength=centralLiquidity?.strength!==null&&centralLiquidity?.strength!==undefined&&Number.isFinite(Number(centralLiquidity.strength))?Number(centralLiquidity.strength):null;
  const liquidityAngle=liquidityStrength===null?0:(liquidityStrength*180/100)-90;
  const liquidityNeedleX=100+70*Math.sin(liquidityAngle*Math.PI/180);
  const liquidityNeedleY=90-70*Math.cos(liquidityAngle*Math.PI/180);
  const liquidityBadgeColor=liquidityStrength===null?muted:liquidityStrength>=75?'#FF5364':liquidityStrength>=50?'#FFC857':'#39FF14';
 const livePcr=optionChain?.status==='live'&&optionChain?.summary?.pcr!==null&&optionChain?.summary?.pcr!==undefined&&Number.isFinite(Number(optionChain.summary.pcr))?Number(optionChain.summary.pcr):null;
 const tradeDecisionReady=aiReady&&optionChainStatus==='live'&&livePcr!==null&&riskScore!==null&&centralDecision?.status==='ready';
 const homeTradeDecision=tradeDecisionReady?centralDecision.smart_trade_signal:'WAIT';
 const homeTradeReason=!aiReady?'Waiting for verified FYERS candle analysis.':optionChainStatus!=='live'||livePcr===null?'Waiting for live option-chain PCR confirmation.':riskScore===null||riskScore>=65?'High or unavailable market risk: no trade signal.':centralDecision?.status!=='ready'?(centralDecision?.smart_trade_reason||centralDecision?.reason||('Central decision status: '+String(centralDecision?.status||'no response')+'. Verify market-data validation.')):homeTradeDecision==='BUY CE'?'Central AI confirms bullish trend and PCR; read-only signal.':homeTradeDecision==='BUY PE'?'Central AI confirms bearish trend and PCR; read-only signal.':(centralDecision?.smart_trade_reason||'Central AI found no aligned directional confirmation; WAIT.');
 const [themeName,bg,card,accent,fg,muted]=THEMES[theme],t=TXT[lang]||TXT[0],light=theme===8||theme===19,green='#28D17C';
 const FONT_OPTIONS=['Helvetica','Arial','Inter','Roboto','Montserrat','Poppins','Futura','Open Sans','Lato','Times New Roman','Georgia','Garamond','Baskerville','Playfair Display','Bodoni','Merriweather','Rockwell','Arvo','Roboto Slab','Clarendon','Pacifico','Lobster','Dancing Script','Brush Script','Caveat','Fira Code','JetBrains Mono','Courier New','Bebas Neue'];
 const FONT_FAMILY_MAP={'Helvetica':'sans-serif','Arial':'sans-serif','Inter':'sans-serif','Roboto':'sans-serif','Montserrat':'sans-serif-medium','Poppins':'sans-serif','Futura':'sans-serif-condensed','Open Sans':'sans-serif','Lato':'sans-serif','Times New Roman':'serif','Georgia':'serif','Garamond':'serif','Baskerville':'serif','Playfair Display':'serif','Bodoni':'serif','Merriweather':'serif','Rockwell':'serif','Arvo':'serif','Roboto Slab':'serif','Clarendon':'serif','Pacifico':'cursive','Lobster':'cursive','Dancing Script':'cursive','Brush Script':'cursive','Caveat':'cursive','Fira Code':'monospace','JetBrains Mono':'monospace','Courier New':'monospace','Bebas Neue':'sans-serif-condensed'};
 const AppText=({style,...props})=>{const flat=StyleSheet.flatten(style)||{};return <RNText {...props} style={[{fontFamily:FONT_FAMILY_MAP[selectedFont]||'sans-serif'},flat,{fontFamily:FONT_FAMILY_MAP[selectedFont]||'sans-serif',fontSize:flat.fontSize?flat.fontSize*fontScale:undefined}]}/>};
 const [bioReady,setBioReady]=useState(false),[appLocked,setAppLocked]=useState(false);
 useEffect(()=>{let active=true;(async()=>{try{const savedTheme=await SecureStore.getItemAsync('vgrow_theme_index');if(active&&savedTheme!==null){const parsedTheme=Number(savedTheme);if(Number.isInteger(parsedTheme)&&parsedTheme>=0&&parsedTheme<THEMES.length)setTheme(parsedTheme);}if(active)setThemeReady(true);const saved=await SecureStore.getItemAsync('vgrow_biometric_lock');if(saved==='enabled'&&active){setFinger(true);setAppLocked(true);const result=await LocalAuthentication.authenticateAsync({promptMessage:'Unlock Vgrow',cancelLabel:'Cancel',disableDeviceFallback:false});if(active&&result.success)setAppLocked(false);}}catch(e){if(active)Alert.alert('Security','Biometric lock could not be started on this device.');}})();return()=>{active=false}},[]);
 const toggleFingerprint=async(enabled)=>{if(!enabled){await SecureStore.deleteItemAsync('vgrow_biometric_lock');setFinger(false);return;}try{const hardware=await LocalAuthentication.hasHardwareAsync();const enrolled=await LocalAuthentication.isEnrolledAsync();if(!hardware||!enrolled){Alert.alert('Fingerprint unavailable','या फोनमध्ये fingerprint/biometric सेट केलेले नाही. आधी फोनच्या Settings मध्ये fingerprint नोंदवा.');return;}const result=await LocalAuthentication.authenticateAsync({promptMessage:'Enable Vgrow fingerprint lock',cancelLabel:'Cancel',disableDeviceFallback:false});if(result.success){await SecureStore.setItemAsync('vgrow_biometric_lock','enabled');setFinger(true);Alert.alert('Security enabled','Vgrow biometric lock enabled.');}}catch(e){Alert.alert('Security error','Biometric lock could not be enabled.');}};
 useEffect(()=>{let active=true;(async()=>{try{const strike=await SecureStore.getItemAsync('vgrow_scalp_strike');const type=await SecureStore.getItemAsync('vgrow_scalp_type');if(active&&strike!==null)setScalpStrike(Number(strike));if(active&&type&&['CE','PE'].includes(type))setScalpType(type);}catch(e){}})();return()=>{active=false}},[]);
 useEffect(()=>{if(!themeReady)return;SecureStore.setItemAsync('vgrow_theme_index',String(theme)).catch(()=>{});},[theme,themeReady]);
 useEffect(()=>{SecureStore.setItemAsync('vgrow_selected_index',selectedIndex).catch(()=>{});},[selectedIndex]);
 const updateNotifyPref=async(key,value)=>{setNotifyPrefs(previous=>({...previous,[key]:value}));await SecureStore.setItemAsync('vgrow_notify_pref_'+key,value?'enabled':'disabled');};
  const previewNotification=async(key,label)=>{try{const channel=NOTIFICATION_CHANNELS[key];if(!channel)throw new Error('Unknown notification category: '+key);let permission=await Notifications.getPermissionsAsync();if(!permission.granted)permission=await Notifications.requestPermissionsAsync();if(!permission.granted){Alert.alert('Notifications blocked','Android notification permission is not granted. Enable notifications for Vgrow and try again.');return;}await ensureNotificationChannels();await Notifications.scheduleNotificationAsync({content:{title:'Vgrow • '+label,body:'हा '+label+' notification sound test आहे.',sound:channel.sound,data:{test:true,type:key}},trigger:{type:Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,seconds:1,channelId:channel.id}});}catch(e){Alert.alert('Notification test failed',String(e?.message||e));}};
  const updateNotifySound=async(value)=>{setNotifySound(value);await SecureStore.setItemAsync('vgrow_notify_sound',value?'enabled':'disabled');};
  const updateNotifyVibration=async(value)=>{setNotifyVibration(value);await SecureStore.setItemAsync('vgrow_notify_vibration',value?'enabled':'disabled');};
  const toggleNotifications=async(enabled)=>{if(enabled){const permission=await Notifications.requestPermissionsAsync();if(!permission.granted){Alert.alert('Notifications disabled','Allow Vgrow notifications in Android Settings to receive market setup alerts.');return;}await ensureNotificationChannels();await SecureStore.setItemAsync('vgrow_notifications_enabled','enabled');setNotify(true);}else{await SecureStore.setItemAsync('vgrow_notifications_enabled','disabled');setNotify(false);}};
  const openFyersAuthorization=async(url,service)=>{
   try{
    const supported=await Linking.canOpenURL(url);
    if(!supported)throw new Error('No browser app is available to open this link.');
    await Linking.openURL(url);
   }catch(error){
    Alert.alert(service+' authorization', 'Browser could not be opened automatically. Open this link manually:\n'+url, [{text:'RETRY',onPress:()=>Linking.openURL(url).catch(()=>Alert.alert('Unable to open browser','Please copy and open the URL manually:\n'+url))},{text:'OK',style:'cancel'}]);
   }
  };
  const refreshFyersAuthorization=async()=>{
   const checks=[['main','https://fyers-smart-ai-1.onrender.com/fyers/status'],['option','https://vgrow-option-chain.onrender.com/fyers/status']];
   await Promise.all(checks.map(async([key,url])=>{
    try{
     const response=await fetch(url);
     if(!response.ok)throw new Error('HTTP '+response.status);
     const data=await response.json();
     setFyersAuthStatus(previous=>({...previous,[key]:data?.authorized===true?'authorized':data?.configured===false?'not_configured':'unauthorized'}));
    }catch(e){setFyersAuthStatus(previous=>({...previous,[key]:'unavailable'}));}
   }));
  };
  useEffect(()=>{if(appIsActive&&page==='settings')refreshFyersAuthorization();},[appIsActive,page]);
 useEffect(()=>{if(!selectedIndexCalculationEnabled||!notify||!aiReady)return;const quotes={status:quoteStatus,quotes:Object.values(marketQuotes||{})};processMarketAlerts(selectedIndex,marketAnalysis,quotes,optionChain,scalpStrike,scalpType,centralDecision).catch(()=>{});},[selectedIndexCalculationEnabled,notify,aiReady,analysisSymbol,selectedIndex,marketAnalysis,quoteStatus,marketQuotes,optionChain,scalpStrike,scalpType]);
 useEffect(()=>{const id=setInterval(()=>setTime(new Date()),60000);return()=>clearInterval(id)},[]);
 useEffect(()=>{let active=true;(async()=>{try{const saved=await SecureStore.getItemAsync('vgrow_ai_performance_records_v1');if(active&&saved){const parsed=JSON.parse(saved);if(Array.isArray(parsed))setPerformanceRecords(parsed);}}catch(e){}finally{if(active)setPerformanceLoaded(true);}})();return()=>{active=false}},[]);
 useEffect(()=>{if(!performanceLoaded)return;SecureStore.setItemAsync('vgrow_ai_performance_records_v1',JSON.stringify(performanceRecords)).catch(()=>{});},[performanceRecords,performanceLoaded]);
 useEffect(()=>{
  if(!indexSubscriptionReady||!webSocketEnabled)return;
  let active=true;
  let socket=null;
  let retryTimer=null;
  let watchdogTimer=null;
  let connectionTimeout=null;
  let reconnecting=false;
  let currentAppState=AppState.currentState||'active';
  let lastTickAt=Date.now();
  let receivedTick=false;
  const isMarketSession=()=>{
   const now=new Date(),day=now.getDay(),minutes=now.getHours()*60+now.getMinutes();
   return day>=1&&day<=5&&minutes>=555&&minutes<=930;
  };
  const scheduleReconnect=(delay=3000)=>{
   if(!active||currentAppState!=='active'||retryTimer)return;
   retryTimer=setTimeout(()=>{retryTimer=null;connect();},delay);
  };
  const forceReconnect=()=>{
   if(!active||currentAppState!=='active'||reconnecting)return;
   reconnecting=true;
   if(connectionTimeout){clearTimeout(connectionTimeout);connectionTimeout=null;}
   const previousSocket=socket;
   socket=null;
   if(previousSocket){
    previousSocket.onopen=null;
    previousSocket.onmessage=null;
    previousSocket.onerror=null;
    previousSocket.onclose=null;
    try{previousSocket.close();}catch(e){}
   }
   setStreamStatus('connecting');
   reconnecting=false;
   scheduleReconnect(1200);
  };
  const connect=()=>{
   if(!active||currentAppState!=='active')return;
   if(socket&&(socket.readyState===WebSocket.OPEN||socket.readyState===WebSocket.CONNECTING))return;
   if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}
   setStreamStatus('connecting');
   receivedTick=false;
   lastTickAt=Date.now();
   try{
    const candidate=new WebSocket('wss://fyers-smart-ai-1.onrender.com/ws/market');
    socket=candidate;
    connectionTimeout=setTimeout(()=>{if(active&&socket===candidate&&candidate.readyState===WebSocket.CONNECTING){setStreamStatus('timeout');forceReconnect();}},12000);
    candidate.onopen=()=>{if(active&&socket===candidate){if(connectionTimeout){clearTimeout(connectionTimeout);connectionTimeout=null;}marketSocketRef.current=candidate;setStreamStatus('connected');sendIndexSubscriptions(indexSubscriptionRef.current);}};
    candidate.onmessage=(event)=>{
     if(!active||socket!==candidate)return;
     try{
      const message=JSON.parse(event.data);
      if(message?.type==='status'){
       const status=String(message.status||'connecting').toLowerCase();
       if(status.includes('stream_error')||status==='error'||status==='unavailable'||status==='message_error'){
        setStreamStatus('error');
        forceReconnect();
        return;
       }
       if(status==='connecting'){setStreamStatus(previous=>previous==='connected'?'connected':message.status||'connecting');return;}
       setStreamStatus(message.status||'connecting');
       return;
      }
      if(message?.type!=='tick'||!message.data)return;
      const tick=message.data;
      const symbol=String(tick.symbol||'');
      const names={'NSE:NIFTY50-INDEX':'NIFTY 50','NSE:NIFTYBANK-INDEX':'BANK NIFTY','NSE:FINNIFTY-INDEX':'FINNIFTY','BSE:SENSEX-INDEX':'SENSEX'};
      const name=names[symbol];
      const indexKeys={'NSE:NIFTY50-INDEX':'NIFTY','NSE:NIFTYBANK-INDEX':'BANKNIFTY','NSE:FINNIFTY-INDEX':'FINNIFTY','BSE:SENSEX-INDEX':'SENSEX'};
      const indexKey=indexKeys[symbol];
      if(!indexKey||(indexKey!=='NIFTY'&&indexSubscriptionRef.current[indexKey]===false))return;
      const price=Number(tick.ltp);
      if(!name||!Number.isFinite(price)||price<=0)return;
      const quote={name,symbol,last_price:price,...(tick.ch!==undefined?{change:tick.ch}:{}),...(tick.chp!==undefined?{change_percent:tick.chp}:{}),...(tick.open_price!==undefined?{open:tick.open_price}:{}),...(tick.high_price!==undefined?{high:tick.high_price}:{}),...(tick.low_price!==undefined?{low:tick.low_price}:{}),...(tick.prev_close_price!==undefined?{previous_close:tick.prev_close_price}:{}),...(tick.vol_traded_today!==undefined?{volume:tick.vol_traded_today}:{})};
      const receivedAt=Date.now();
      receivedTick=true;
      lastTickAt=receivedAt;
      latestStreamTicks.current[name]={quote,receivedAt};
      if(receivedAt-lastCentralTickSentAt.current>=1000){
       lastCentralTickSentAt.current=receivedAt;
       setLatestCentralTick({name,symbol,price,last_price:price,change:quote.change??null,change_percent:quote.change_percent??null,received_at:receivedAt});
      }
      setMarketQuotes(previous=>({...previous,[name]:{...(previous[name]||{}),...quote}}));
      setStreamStatus('live');
     }catch(e){setStreamStatus('error');}
    };
    candidate.onerror=()=>{
     if(active&&socket===candidate){
      setStreamStatus('error');
      forceReconnect();
     }
    };
    candidate.onclose=()=>{
     if(connectionTimeout){clearTimeout(connectionTimeout);connectionTimeout=null;}
     if(active&&socket===candidate){
      socket=null;
      if(marketSocketRef.current===candidate)marketSocketRef.current=null;
      setStreamStatus('disconnected');
      scheduleReconnect(3000);
     }
    };
   }catch(e){
    setStreamStatus('error');
    scheduleReconnect(5000);
   }
  };
  const appStateSubscription=AppState.addEventListener('change',(nextState)=>{
   const previousState=currentAppState;
   currentAppState=nextState;
   if(nextState==='active'&&previousState!=='active'){
    if(!socket||socket.readyState===WebSocket.CLOSED||socket.readyState===WebSocket.CLOSING)forceReconnect();
   }
  });
  connect();
  watchdogTimer=setInterval(()=>{
   if(!active||currentAppState!=='active'||!isMarketSession()||!receivedTick)return;
   if(Date.now()-lastTickAt>30000)forceReconnect();
  },10000);
  return()=>{
   active=false;
   if(retryTimer)clearTimeout(retryTimer);
   if(watchdogTimer)clearInterval(watchdogTimer);
   if(connectionTimeout){clearTimeout(connectionTimeout);connectionTimeout=null;}
   appStateSubscription.remove();
   if(socket){
    if(marketSocketRef.current===socket)marketSocketRef.current=null;
    socket.onopen=null;
    socket.onmessage=null;
    socket.onerror=null;
    socket.onclose=null;
    try{socket.close();}catch(e){}
   }
  };
 },[indexSubscriptionReady,webSocketEnabled]); // VGROW_FYERS_WEBSOCKET_STREAM
 useEffect(()=>{const ticks=latestStreamTicks.current;const fresh=Object.entries(ticks).filter(([,item])=>Date.now()-item.receivedAt<20000);if(!fresh.length)return;setMarketQuotes(previous=>{let changed=false;const next={...previous};for(const [name,item] of fresh){if(Number(next[name]?.last_price)!==Number(item.quote.last_price)){next[name]={...(next[name]||{}),...item.quote};changed=true;}}return changed?next:previous;});},[marketQuotes]); // Preserve recent WebSocket ticks when REST polling refreshes quotes
 useEffect(()=>{let active=true;if(!appIsActive||!indexSubscriptionReady)return()=>{active=false;};const enabledIndices=['NIFTY',...['BANKNIFTY','FINNIFTY','SENSEX'].filter(index=>indexSubscriptionEnabled[index]!==false)].join(',');const loadQuotes=async()=>{try{const response=await fetch('https://fyers-smart-ai-1.onrender.com/market/quotes?enabled_indices='+encodeURIComponent(enabledIndices));const data=await response.json();if(!response.ok)throw new Error(data.detail||'Quote feed unavailable');const next={};(data.quotes||[]).forEach(q=>{next[q.name]=q});if(active){setMarketQuotes(next);setQuoteStatus(data.status==='live'?'live':'empty');}}catch(e){if(active){setMarketQuotes({});setQuoteStatus('error');}}};loadQuotes();const timer=setInterval(loadQuotes,15000);return()=>{active=false;clearInterval(timer)}},[appIsActive,indexSubscriptionReady,indexSubscriptionEnabled]); // VGROW_FYERS_QUOTES_POLL
 useEffect(()=>{let active=true;if(!appIsActive)return()=>{active=false;};optionTickCache.current={};const loadOptionChain=async()=>{let unauthorized=false;try{setOptionChainStatus('loading');const url='https://vgrow-option-chain.onrender.com/option-chain?symbol='+encodeURIComponent(optionUnderlying)+'&strikecount=20';const response=await fetch(url);const data=await response.json();if(!response.ok){unauthorized=response.status===401||response.status===403||(response.status===503&&/not authorized|authorize at/i.test(String(data.detail||'')));throw new Error(data.detail||'Option chain unavailable');}setOptionAuthRequired(false);if(active){const cached=optionTickCache.current;const rows=(data.options_chain||[]).map(row=>{const tick=cached[row.symbol];return tick?{...row,...tick}:row;});setOptionChain({...data,options_chain:rows});setOptionChainStatus(data.status==='live'?'live':data.status||'empty');}}catch(e){if(active){setOptionChain(null);setOptionAuthRequired(unauthorized);setOptionChainStatus(unauthorized?'unauthorized':'error');}}};loadOptionChain();const timer=setInterval(loadOptionChain,30000);return()=>{active=false;clearInterval(timer)}},[optionUnderlying,appIsActive]); // VGROW_FYERS_OPTION_CHAIN_POLL 
 useEffect(()=>{
  let active=true,socket=null,retryTimer=null;
  let appState=AppState.currentState||'active';
  const shouldConnect=page==='options';
  const connect=()=>{
   if(!active||!shouldConnect||appState!=='active'||socket)return;
   try{
    setOptionStreamStatus('connecting');
    const candidate=new WebSocket('wss://vgrow-option-chain.onrender.com/ws/options');
    socket=candidate;
    candidate.onopen=()=>{if(active&&socket===candidate)candidate.send(JSON.stringify({symbol:optionUnderlying}));};
    candidate.onmessage=(event)=>{
     if(!active||socket!==candidate)return;
     try{
      const message=JSON.parse(event.data);
      if(message?.type==='status'){setOptionStreamStatus(String(message.status||'connecting').toLowerCase());return;}
      if(message?.type!=='tick'||!message.data)return;
      const tick=message.data,symbol=String(tick.symbol||'');
      if(!symbol)return;
      const numeric=(...keys)=>{for(const key of keys){const value=tick[key];if(value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value)))return Number(value);}return undefined;};
      const patch={};
      const ltp=numeric('ltp','last_traded_price');if(ltp!==undefined)patch.ltp=ltp;
      const oi=numeric('oi','open_interest');if(oi!==undefined)patch.oi=oi;
      const oiChange=numeric('oich','oi_change','change_in_oi');if(oiChange!==undefined)patch.oi_change=oiChange;
      const volume=numeric('vol_traded_today','volume');if(volume!==undefined)patch.volume=volume;
      const iv=numeric('iv','implied_volatility');if(iv!==undefined)patch.iv=iv;
      const bid=numeric('bid','bid_price');if(bid!==undefined)patch.bid=bid;
      const ask=numeric('ask','ask_price');if(ask!==undefined)patch.ask=ask;
      if(!Object.keys(patch).length)return;
      optionTickCache.current[symbol]={...(optionTickCache.current[symbol]||{}),...patch};
      setOptionChain(previous=>{
       if(!previous||!Array.isArray(previous.options_chain))return previous;
       let found=false;
       const rows=previous.options_chain.map(row=>{if(row.symbol!==symbol)return row;found=true;return {...row,...patch};});
       return found?{...previous,options_chain:rows}:previous;
      });
      setOptionStreamStatus('live');
     }catch(e){setOptionStreamStatus('message_error');}
    };
    candidate.onerror=()=>{if(active&&socket===candidate)setOptionStreamStatus('stream_error');};
    candidate.onclose=()=>{if(active&&socket===candidate){socket=null;setOptionStreamStatus('disconnected');if(appState==='active')retryTimer=setTimeout(connect,4000);}};
   }catch(e){setOptionStreamStatus('unavailable');if(appState==='active')retryTimer=setTimeout(connect,5000);}
  };
  const subscription=AppState.addEventListener('change',next=>{
   appState=next;
   if(next==='active'){if(socket&&socket.readyState===WebSocket.OPEN){socket.send(JSON.stringify({symbol:optionUnderlying}));}else connect();}
   else{if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}const old=socket;socket=null;if(old){old.onclose=null;try{old.close();}catch(e){}}setOptionStreamStatus('paused');}
  });
  if(shouldConnect)connect();else setOptionStreamStatus('paused');
  return()=>{active=false;subscription.remove();if(retryTimer)clearTimeout(retryTimer);const old=socket;socket=null;if(old){old.onclose=null;old.onmessage=null;old.onopen=null;try{old.close();}catch(e){}}};
 },[optionUnderlying,page]); // VGROW_INDEPENDENT_OPTION_STREAM
 useEffect(()=>{if(!optionLiveReady)return;const stamp=String(optionChain?.last_updated||optionChain?.timestamp||'');if(!stamp)return;setOptionSnapshotHistory(prev=>{if(prev.some(x=>x.stamp===stamp))return prev;const snap={stamp,callOi:optionCallOI,putOi:optionPutOI,rows:optionValidRows.map(x=>({strike:Number(x.strike_price),type:x.option_type,oi:Number(x.oi),oiChange:Number(x.oi_change),ltp:Number(x.ltp),volume:Number(x.volume)}))};return [snap,...prev].slice(0,30);});},[optionLiveReady,optionChain,optionCallOI,optionPutOI]);
 useEffect(()=>{if(!optionLiveReady)return;const setup=optionVerdict!=='PENDING'?optionVerdict:optionBreakout;if(!setup||setup==='PENDING'||setup==='NONE')return;const stamp=String(optionChain?.last_updated||optionChain?.timestamp||'');if(!stamp)return;const id=selectedIndex+':'+stamp+':'+setup;setOptionSignalHistory(prev=>prev.some(x=>x.id===id)?prev:[{id,setup,stamp,index:selectedIndex,pcr:optionPcr,spot:optionSpot,reason:'Verified option-chain PCR and FYERS AI market bias / breakout status',invalidation:setup==='BULLISH'&&putWall?putWall.strike_price:setup==='BEARISH'&&callWall?callWall.strike_price:null},...prev].slice(0,50));},[optionLiveReady,optionChain,optionVerdict,optionBreakout,selectedIndex,optionPcr,optionSpot,putWall,callWall]);
 useEffect(()=>{let active=true;if(!appIsActive)return()=>{active=false;};const loadAnalysis=async()=>{try{if(!marketAnalysis)setAnalysisStatus('loading');const url='https://fyers-smart-ai-1.onrender.com/market/analysis?symbol='+encodeURIComponent(analysisSymbol)+'&resolution='+encodeURIComponent(analysisResolution);const response=await fetch(url);const data=await response.json();if(!response.ok)throw new Error(data.detail||'Analysis feed unavailable');if(active){setMarketAnalysis(data);setAnalysisStatus(data.status==='live'?'live':data.status||'pending');}}catch(e){if(active){setAnalysisStatus('error');}}};loadAnalysis();const timer=setInterval(loadAnalysis,30000);return()=>{active=false;clearInterval(timer)}},[analysisSymbol,analysisResolution,appIsActive]); // VGROW_FYERS_CANDLE_ANALYSIS_POLL
 // Independent read-only snapshots for AI Automatic Strike Selection.
 // Uses only the existing analysis endpoint; no live-feed or WebSocket changes.
 // Each timeframe publishes independently so a slow 1m/3m/15m request cannot block 5m AI.
 useEffect(()=>{let active=true;if(!appIsActive)return()=>{active=false;};const loadScalpingTimeframes=async()=>{const resolutions=analysisResolution==="5"?["1","3","15"]:["1","3","5","15"];const loadOne=async resolution=>{const url='https://fyers-smart-ai-1.onrender.com/market/analysis?symbol='+encodeURIComponent(analysisSymbol)+'&resolution='+resolution;const controller=typeof AbortController!=='undefined'?new AbortController():null;let timeout=null;try{const timeoutPromise=new Promise((_,reject)=>{timeout=setTimeout(()=>{if(controller)controller.abort();reject(new Error(resolution+'m snapshot timed out after 15 seconds.'));},15000);});const response=await Promise.race([fetch(url,controller?{signal:controller.signal}:undefined),timeoutPromise]);let data={};try{data=await response.json();}catch(e){throw new Error(resolution+'m returned invalid JSON (HTTP '+response.status+').');}if(!response.ok)throw new Error(resolution+'m HTTP '+response.status+': '+String(data.detail||data.message||'snapshot request failed'));const candles=Array.isArray(data.candles)?data.candles:[];if(active){setSmartScalpTimeframes(previous=>({...previous,[resolution]:candles}));setSmartScalpTimeframeStatus(previous=>({...previous,[resolution]:{ok:true,count:candles.length,status:data.status||'unknown',symbol:data.symbol||analysisSymbol}}));}}finally{if(timeout!==null)clearTimeout(timeout);}};await Promise.all(resolutions.map(async resolution=>{try{await loadOne(resolution);}catch(error){if(active){setSmartScalpTimeframes(previous=>({...previous,[resolution]:[]}));setSmartScalpTimeframeStatus(previous=>({...previous,[resolution]:{ok:false,count:0,error:String(error?.message||error||'Unknown request error')}}));}}}));};setSmartScalpTimeframes({});setSmartScalpTimeframeStatus({});loadScalpingTimeframes();const timer=setInterval(loadScalpingTimeframes,60000);return()=>{active=false;clearInterval(timer)}},[analysisSymbol,appIsActive]);
 useEffect(()=>{if(optionChain)setOptionChainReceivedAt(Date.now());else setOptionChainReceivedAt(0);},[optionChain]);

 useEffect(()=>{let active=true;if(!selectedIndexCalculationEnabled){setCentralDecision(null);setCentralDecisionError('AI calculations are OFF for '+selectedIndex+'. Enable them in Settings.');return()=>{active=false;};}const runDecision=async()=>{const verified5m=Array.isArray(smartScalpTimeframes?.['5'])&&smartScalpTimeframes['5'].length?smartScalpTimeframes['5']:(analysisResolution==='5'&&Array.isArray(marketAnalysis?.candles)?marketAnalysis.candles:[]);const verified15m=Array.isArray(smartScalpTimeframes?.['15'])?smartScalpTimeframes['15']:[];const radarCandlesReady=verified5m.length>=22;if(!aiReady&&!radarCandlesReady){if(active){const fiveStatus=smartScalpTimeframeStatus['5'];const detail=fiveStatus?.ok?'Received '+fiveStatus.count+' verified 5-minute candles (need at least 22).':(fiveStatus?.error||'5-minute snapshot request is still pending.');setCentralDecision(null);setCentralDecisionError('Waiting for verified 5-minute candles. '+detail+' No other timeframe is substituted.');}return;}try{const response=await fetch('https://fyers-smart-ai-1.onrender.com/decision/context',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({indicators:analysisIndicators,market_bias:aiAnalysis.market_bias,risk_score:riskScore,option_pcr:livePcr,data_validation:marketAnalysis?.resolution==='5'?marketAnalysis?.data_validation||null:null,tool_inputs:{market_direction:aiAnalysis.direction,breakout_status:aiAnalysis.breakout_status,last_close:(verified5m.slice(-1)?.[0]?.close??null),breakout_candles:verified5m,candles_5m:verified5m,candles_15m:verified15m,option_chain_rows:optionRows,support:analysisIndicators.support,resistance:analysisIndicators.resistance,trend_stability:trendStability,momentum_score:momentumScore,sentiment_ready:sentimentReady,sentiment_label:sentimentLabel,sentiment_up:breadthUp,sentiment_down:breadthDown,scalp_data_ready:scalpDataReady,scalp_type:scalpType,scalp_bull_score:scalpBullScore,scalp_bear_score:scalpBearScore,live_market_tick:latestCentralTick,option_chain_confirmation:{ready:optionLiveReady&&optionCallOI>0&&optionPutOI>0,call_oi:optionCallOI,put_oi:optionPutOI,atm_call_iv:atmCall?.iv??null,atm_put_iv:atmPut?.iv??null}}})});const data=await response.json();if(!response.ok)throw new Error('Central decision HTTP '+response.status);if(active){setCentralDecision(data);setCentralDecisionError(data?.status==='ready'?'':(data?.message||'Central Engine returned pending inputs.'));}}catch(e){if(active){setCentralDecision(null);setCentralDecisionError(String(e?.message||'Central Engine request failed.'));}}};const decisionTimer=setTimeout(()=>{runDecision();},400);return()=>{active=false;clearTimeout(decisionTimer);};},[selectedIndexCalculationEnabled,aiReady,optionChain,optionChainStatus,optionLiveReady,optionCallOI,optionPutOI,atmCall?.iv,atmPut?.iv,livePcr,riskScore,marketAnalysis,smartScalpTimeframes,smartScalpTimeframeStatus,analysisIndicators,aiAnalysis.market_bias,aiAnalysis.breakout_status,trendStability,momentumScore,sentimentReady,sentimentLabel,breadthUp,breadthDown,scalpDataReady,scalpType,scalpBullScore,scalpBearScore]);
 useEffect(()=>{if(!selectedIndexCalculationEnabled||!performanceLoaded||analysisStatus!=='live'||!marketAnalysis||!Array.isArray(marketAnalysis.candles)||!marketAnalysis.candles.length)return;const last=marketAnalysis.candles[marketAnalysis.candles.length-1];const candleTime=String(last.time||marketAnalysis.last_updated||'');const dedupe=selectedIndex+':'+candleTime;if(!candleTime||performanceLastCandle===dedupe)return;const now=new Date();const minutes=now.getHours()*60+now.getMinutes();if(minutes<555||minutes>=930)return;const close=Number(last.close);if(!Number.isFinite(close)||close<=0)return;setPerformanceLastCandle(dedupe);setPerformanceRecords(previous=>{let next=previous.map(record=>{if(record.status!=='PENDING'||record.index!==selectedIndex||record.candleTime===candleTime||record.date!==perfDateKey(now))return record;const correct=record.direction==='UP'?close>record.entryPrice:close<record.entryPrice;return {...record,status:correct?'SUCCESS':'FAILED',resolvedAt:candleTime,resultPrice:close};});const indicators=marketAnalysis.shared_indicators||marketAnalysis.indicators||{},ai=marketAnalysis.ai_analysis||{};const valid=(v)=>v!==null&&v!==undefined&&Number.isFinite(Number(v));const signals=[];if(valid(indicators.rsi14)){if(Number(indicators.rsi14)>50)signals.push(['RSI','UP']);else if(Number(indicators.rsi14)<50)signals.push(['RSI','DOWN']);}if(valid(indicators.macd)&&valid(indicators.macd_signal))signals.push(['MACD',Number(indicators.macd)>Number(indicators.macd_signal)?'UP':'DOWN']);if(valid(indicators.ema20)&&valid(indicators.ema50)&&Number(indicators.ema20)!==Number(indicators.ema50))signals.push(['EMA 20 / 50',Number(indicators.ema20)>Number(indicators.ema50)?'UP':'DOWN']);if(valid(indicators.vwap)&&close!==Number(indicators.vwap))signals.push(['VWAP',close>Number(indicators.vwap)?'UP':'DOWN']);if(valid(indicators.supertrend)&&Number(indicators.supertrend_direction?indicators.supertrend_direction==="BULLISH":close>Number(indicators.supertrend)))signals.push(['Supertrend',indicators.supertrend_direction==="BEARISH"?'DOWN':'UP']);if(valid(last.volume)&&marketAnalysis.candles.length>=21){const prior=marketAnalysis.candles.slice(-21,-1).map(c=>Number(c.volume)).filter(v=>Number.isFinite(v)&&v>0);if(prior.length===20){const avg=prior.reduce((a,b)=>a+b,0)/20;if(avg>0&&Number(last.volume)>=avg*1.5&&Number(last.close)!==Number(last.open))signals.push(['Volume',Number(last.close)>Number(last.open)?'UP':'DOWN']);}}if(ai.breakout_status==='BREAKOUT')signals.push(['Breakout / Breakdown','UP']);else if(ai.breakout_status==='BREAKDOWN')signals.push(['Breakout / Breakdown','DOWN']);if(ai.bull_trap===true)signals.push(['Bull Trap','DOWN']);if(ai.bear_trap===true)signals.push(['Bear Trap','UP']);if(trendStability!==null)signals.push(['Trend Stability',trendStability>=50?'UP':'DOWN']);if(momentumScore!==null)signals.push(['Momentum Intensity',momentumScore>=50?(close>=Number(last.open)?'UP':'DOWN'):(close<Number(last.open)?'DOWN':'UP')]);if(sentimentReady&&centralSentimentLabel!=='NEUTRAL'&&centralSentimentLabel!=='WAITING')signals.push(['Market Sentiment',centralSentimentLabel==='BULLISH'?'UP':'DOWN']);if(ai.market_bias==='BULLISH')signals.push(['AI Analysis','UP']);else if(ai.market_bias==='BEARISH')signals.push(['AI Analysis','DOWN']);if(ai.market_bias==='BULLISH')signals.push(['Smart AI Decision','UP']);else if(ai.market_bias==='BEARISH')signals.push(['Smart AI Decision','DOWN']);
const previousClose=Number(marketAnalysis.candles[marketAnalysis.candles.length-2]?.close);const support=Number(indicators.support),resistance=Number(indicators.resistance);if(Number.isFinite(previousClose)&&Number.isFinite(resistance)&&close>resistance&&previousClose<=resistance)signals.push(['Resistance Break','UP']);if(Number.isFinite(previousClose)&&Number.isFinite(support)&&close<support&&previousClose>=support)signals.push(['Support Break','DOWN']);const outlook=String(ai.next_5_minute_outlook||ai.next_5m_outlook||'').toUpperCase();if(outlook.includes('BULL'))signals.push(['Next 5-minute Outlook','UP']);else if(outlook.includes('BEAR'))signals.push(['Next 5-minute Outlook','DOWN']);if(ai.bull_trap===true)signals.push(['Bull Trap','DOWN']);if(ai.bear_trap===true)signals.push(['Bear Trap','UP']);if(homeTradeDecision==='BUY CE')signals.push(['Smart AI Trade Decision','UP']);else if(homeTradeDecision==='BUY PE')signals.push(['Smart AI Trade Decision','DOWN']);if(scalpSignal==='BUY CE')signals.push(['AI Smart Scalping','UP']);else if(scalpSignal==='BUY PE')signals.push(['AI Smart Scalping','DOWN']);const existing=new Set(next.map(x=>x.id));signals.forEach(([tool,direction])=>{const id=selectedIndex+':'+candleTime+':'+tool;if(!existing.has(id))next.push({id,date:perfDateKey(now),time:now.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',hour12:false}),candleTime,index:selectedIndex,tool,direction,entryPrice:close,status:'PENDING'});});SecureStore.setItemAsync('vgrow_ai_performance_records_v1',JSON.stringify(next)).catch(()=>{});return next;});},[selectedIndexCalculationEnabled,performanceLoaded,analysisStatus,marketAnalysis,selectedIndex,performanceLastCandle,sentimentReady,centralSentimentLabel,homeTradeDecision,scalpSignal]);
 const s=StyleSheet.create({
 root:{flex:1,backgroundColor:bg},header:{paddingHorizontal:16,paddingTop:(StatusBar.currentHeight||24)+10,paddingBottom:14,minHeight:120,backgroundColor:card,borderBottomWidth:1,borderBottomColor:accent+'88',flexDirection:'row',justifyContent:'space-between',alignItems:'center'},
 logoRow:{flexDirection:'row',alignItems:'center'},logoImage:{width:50,height:50,resizeMode:'contain',marginRight:8},logo:{fontSize:21,fontWeight:'900',color:fg,letterSpacing:1},muted:{color:muted,fontSize:12,marginTop:5},accent:{color:accent,fontWeight:'800'},green:{color:green,fontWeight:'800'},
 body:{paddingHorizontal:14,paddingTop:15,paddingBottom:28},pageTitle:{color:fg,fontSize:25,fontWeight:'900',letterSpacing:.5,marginBottom:3},pageSub:{color:muted,fontSize:12,marginBottom:15},
 box:{backgroundColor:card,borderColor:accent+'35',borderWidth:1,borderRadius:17,padding:15,marginBottom:12},boxTitle:{color:fg,fontSize:15,fontWeight:'800',letterSpacing:.7,marginBottom:12},eyebrow:{color:muted,fontSize:9,fontWeight:'800',letterSpacing:1.1,marginBottom:7},
 marketGrid:{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'},marketCard:{width:'48.3%',backgroundColor:bg,borderRadius:13,padding:12,marginBottom:9,borderWidth:1,borderColor:accent+'35'},marketName:{color:fg,fontSize:14,fontWeight:'800'},marketValue:{color:fg,fontSize:20,fontWeight:'900',marginTop:8},marketChange:{color:muted,fontSize:11,marginTop:4},
 split:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},pill:{paddingHorizontal:10,paddingVertical:6,borderRadius:20,backgroundColor:accent+'20'},pillText:{color:accent,fontSize:10,fontWeight:'800'},
 row:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',paddingVertical:10,borderBottomWidth:1,borderBottomColor:'#77847725'},rowLabel:{color:muted,fontSize:12},value:{color:fg,fontSize:12,fontWeight:'700'},
 barTrack:{height:8,backgroundColor:'#77847735',borderRadius:8,overflow:'hidden',marginTop:9},barFill:{height:8,backgroundColor:accent,borderRadius:8},
 wrap:{flexDirection:'row',flexWrap:'wrap',marginTop:10},chip:{borderWidth:1,borderRadius:12,paddingHorizontal:11,paddingVertical:9,marginRight:7,marginBottom:8},chipText:{fontSize:11,fontWeight:'700'},
 setting:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',paddingVertical:13,borderBottomWidth:1,borderBottomColor:'#77847725'},settingTitle:{color:fg,fontSize:13,fontWeight:'700'},settingDesc:{color:muted,fontSize:10,marginTop:4},
 navSafe:{backgroundColor:card,borderTopWidth:2,borderColor:accent+'88',paddingBottom:34},nav:{flexDirection:'row',paddingTop:12,paddingBottom:4},navItem:{flex:1,alignItems:'center',justifyContent:'center',paddingVertical:5},navDot:{width:4,height:4,borderRadius:4,marginTop:5},navText:{fontSize:10,fontWeight:'900'},footer:{color:green,textAlign:'center',paddingTop:10,paddingBottom:4,fontSize:9,fontWeight:'800',letterSpacing:.5},
 chartPanel:{minHeight:315,backgroundColor:bg,borderRadius:12,padding:12,justifyContent:'space-between',overflow:'hidden'},chartGrid:{position:'absolute',left:0,right:0,height:1,backgroundColor:'#82918420'},candleRow:{flexDirection:'row',alignItems:'stretch',justifyContent:'space-around',height:145,paddingHorizontal:3},candle:{width:8,borderRadius:2,position:'absolute'},wick:{width:2,position:'absolute',alignSelf:'center'},chartCaption:{color:muted,fontSize:9}
 });

 const INFO={
 'LIVE MARKET':['Live Market','Shows real-time index and price movement from the connected broker.','कनेक्ट केलेल्या ब्रोकरकडून बाजाराचे थेट भाव आणि हालचाल दाखवतो.'],
 'MARKET SENTIMENT':['Market Sentiment','Summarizes whether overall market participation is bullish, bearish or neutral.','एकूण बाजारात तेजी, मंदी की तटस्थ वातावरण आहे हे सांगतो.'],
 'AI ANALYSIS':['AI Analysis','Combines verified price, volume, trend and indicator data to explain the market setup.','पडताळलेले भाव, व्हॉल्यूम, ट्रेंड आणि इंडिकेटर्स एकत्र करून बाजाराचे विश्लेषण करतो.'],
 'SUPPORT & RESISTANCE':['Support & Resistance','Identifies price zones where demand or supply may slow or reverse price movement.','ज्या भावाच्या पातळीवर खरेदी किंवा विक्रीमुळे भाव थांबू किंवा वळू शकतो ते स्तर शोधतो.'],
 'TECHNICAL INDICATORS':['Technical Indicators','Uses mathematical calculations on price and volume to assess trend, momentum and participation.','भाव आणि व्हॉल्यूमच्या गणनेतून ट्रेंड, वेग आणि बाजारातील सहभाग समजतो.'],
 'RSI':['Relative Strength Index (RSI)','Measures momentum on a 0–100 scale; commonly used to assess overbought and oversold conditions.','0 ते 100 स्केलवर भावाचा वेग मोजतो; Overbought आणि Oversold स्थिती समजण्यास मदत करतो.'],
 'MACD':['MACD','Compares moving averages to assess trend direction, momentum and possible crossovers.','Moving Average ची तुलना करून ट्रेंड, मोमेंटम आणि संभाव्य क्रॉसओव्हर दाखवतो.'],
 'VWAP':['VWAP','Volume Weighted Average Price; shows the average traded price weighted by volume.','व्हॉल्यूमनुसार भारित सरासरी भाव दाखवतो; बाजारातील सरासरी व्यवहारभाव समजतो.'],
 'EMA 20 / 50':['EMA 20 / 50','Exponential moving averages that give more weight to recent prices and help identify trend direction.','अलीकडील भावांना जास्त महत्त्व देणाऱ्या सरासरी रेषा; ट्रेंडची दिशा ओळखण्यास मदत करतात.'],
 'SUPERTREND':['Supertrend','A volatility-based trend indicator that can help identify trend direction and trailing levels.','Volatility वर आधारित ट्रेंड इंडिकेटर; ट्रेंडची दिशा आणि संभाव्य trailing level दाखवतो.'],
 'VOLUME':['Volume','Shows how many units or contracts traded; helps judge participation behind a price move.','किती शेअर्स किंवा कॉन्ट्रॅक्ट्सचा व्यवहार झाला ते दाखवतो; भावाच्या हालचालीमागील सहभाग समजतो.'],
 'RISK METER':['Risk Meter','Combines volatility, trend stability and momentum to describe market risk.','Volatility, ट्रेंडची स्थिरता आणि momentum एकत्र करून बाजारातील जोखीम दाखवतो.'],
 'BULLISH / BEARISH / SIDEWAYS':['Market Bias','Classifies the prevailing market structure as bullish, bearish or sideways using multiple signals.','अनेक संकेतांच्या आधारे बाजार तेजीचा, मंदीचा की मर्यादित रेंजमध्ये आहे हे ठरवतो.'],
 'CALL WRITING / UNWINDING':['Call Writing / Unwinding','Uses changes in call open interest with price and volume to detect writing or position closure.','Call OI मधील बदल, भाव आणि व्हॉल्यूम पाहून नवीन writing किंवा positions बंद होणे ओळखतो.'],
 'PUT WRITING / UNWINDING':['Put Writing / Unwinding','Uses changes in put open interest with price and volume to detect writing or position closure.','Put OI मधील बदल, भाव आणि व्हॉल्यूम पाहून writing किंवा positions बंद होणे ओळखतो.'],
 'FRESH LONG POSITIONS':['Fresh Long Positions','Looks for rising price, rising open interest and supporting volume as a possible fresh-long clue.','भाव आणि OI वाढणे तसेच व्हॉल्यूमचा आधार यावरून नवीन Long positions चा संकेत शोधतो.'],
 'FRESH SHORT POSITIONS':['Fresh Short Positions','Looks for falling price with rising open interest and supporting volume as a possible fresh-short clue.','भाव घसरणे आणि OI वाढणे यावरून नवीन Short positions चा संकेत शोधतो.'],
 'PCR':['Put Call Ratio (PCR)','Compares put open interest or volume with calls to gauge options positioning; not a standalone signal.','Put आणि Call OI किंवा Volume ची तुलना करून options मधील positioning समजतो; हा एकटाच निर्णयाचा संकेत नाही.'],
 'MAX PAIN':['Max Pain','Estimates the strike at which option buyers collectively may have the greatest expiration loss, based on open interest.','Open Interest वरून expiry वेळी option buyers चे एकत्रित नुकसान सर्वाधिक होऊ शकणारा strike अंदाजतो.'],
 'IV & OPTION GREEKS':['IV & Option Greeks','IV estimates expected volatility; Delta, Gamma, Theta and Vega describe option-price sensitivities.','IV अपेक्षित volatility दर्शवते; Delta, Gamma, Theta आणि Vega option च्या भावातील संवेदनशीलता दाखवतात.'],
 'DELTA':['Delta','Estimates how much an option price may change for a one-point move in the underlying.','Underlying च्या 1 point हालचालीमुळे option चा भाव किती बदलू शकतो याचा अंदाज.'],
 'GAMMA':['Gamma','Measures how quickly an option’s Delta changes as the underlying price moves.','Underlying चा भाव बदलल्यावर Delta किती वेगाने बदलतो ते मोजतो.'],
 'THETA':['Theta','Estimates the option premium lost to the passage of time, all else equal.','इतर घटक स्थिर असताना वेळ गेल्यामुळे option premium किती कमी होऊ शकतो ते दर्शवतो.'],
 'VEGA':['Vega','Measures option-price sensitivity to a change in implied volatility.','Implied Volatility बदलल्यास option चा भाव किती बदलू शकतो ते मोजतो.'],
 'BULL TRAP DETECTION':['Bull Trap','Looks for a failed upside breakout that quickly falls back below the breakout level.','वरचा breakout टिकत नाही आणि भाव पुन्हा breakout level खाली येतो का ते शोधतो.'],
 'BEAR TRAP DETECTION':['Bear Trap','Looks for a failed downside breakdown that quickly recovers above the breakdown level.','खालचा breakdown टिकत नाही आणि भाव पुन्हा breakdown level वर येतो का ते शोधतो.'],
 'BREAKOUT':['Breakout Detection','Checks whether price moves above resistance with supporting volume and follow-through.','भाव resistance च्या वर पुरेशा व्हॉल्यूमसह टिकतो का ते तपासतो.'],
 'BREAKDOWN':['Breakdown Detection','Checks whether price moves below support with supporting volume and follow-through.','भाव support च्या खाली पुरेशा व्हॉल्यूमसह टिकतो का ते तपासतो.'],
 'SMART MONEY & OI DETECTION':['Smart Money & OI Detection','Highlights unusual open-interest and volume changes alongside price action; it cannot identify an institution with certainty.','भावासोबत OI आणि Volume मधील असामान्य बदल दाखवतो; यावरून कोणती संस्था व्यवहार करते हे निश्चित कळत नाही.'],
 'NEXT 5 MINUTE OUTLOOK':['Next 5-Minute Outlook','Estimates a probability-based short-term direction from available signals; it is not a guarantee.','उपलब्ध संकेतांवरून पुढील 5 मिनिटांची संभाव्य दिशा मोजतो; ही खात्री नसते.'],
 'AI CONFIDENCE':['AI Confidence','Shows how strongly the available, validated signals agree; it is not a profit probability.','उपलब्ध आणि पडताळलेल्या संकेतांमध्ये किती एकमत आहे ते दाखवतो; हा नफ्याचा probability नाही.'],
 'MARKET BIAS':['Market Bias','Summarizes the dominant directional tendency from trend, momentum and market breadth.','Trend, Momentum आणि Market Breadth वरून बाजाराची प्रमुख दिशा सांगतो.'],
 'FALL / DOWNSIDE MOVE':['Fall / Downside Move','Detects weakening price structure and downside momentum using price, volume and support levels.','भाव, व्हॉल्यूम आणि Support पाहून घसरणीची रचना व मंदीचा वेग ओळखतो.'],
 'TRADE DECISION':['Smart AI Trade Decision','Combines trend, momentum, volume, sentiment, option-chain data, support/resistance and risk. It returns CALL CE, CALL PE or WAIT only when verified live data and rules are available.','Trend, Momentum, Volume, Sentiment, Option Chain, Support/Resistance आणि Risk एकत्र तपासतो. पडताळलेला Live Data आणि नियम उपलब्ध असतील तेव्हाच CALL CE, CALL PE किंवा WAIT निर्णय देतो.']
 };
 const searchMatches=featureSearch.trim()?Object.entries(INFO).filter(([key,item])=>(key+' '+item[0]+' '+item[1]).toLowerCase().includes(featureSearch.trim().toLowerCase())).slice(0,8):[];
 const showInfo=(label)=>{const key=String(label||'').toUpperCase();const item=INFO[key]||[String(label||'Information'),'Explains this feature and the data it uses.','या फीचरचे काम आणि ते वापरत असलेला डेटा समजावतो.'];Alert.alert(item[0],item[1]+'\\n\\nमराठी: '+item[2]);};
 const InfoButton=({label})=><TouchableOpacity onPress={()=>showInfo(label)} accessibilityRole="button" accessibilityLabel={'Information about '+label} style={{paddingHorizontal:5,paddingVertical:3,marginLeft:3,flexShrink:0}}><AppText style={{color:accent,fontSize:15,fontWeight:'900'}}>ⓘ</AppText></TouchableOpacity>;

 const Card=({title,children,extra})=><View style={s.box}><View style={s.split}><View style={{flexDirection:'row',alignItems:'center',flex:1}}><AppText style={s.boxTitle}>{title}</AppText><InfoButton label={title}/></View>{extra||null}</View>{children}</View>;
 const Row=({label,value='--'})=><View style={s.row}><View style={{flexDirection:'row',alignItems:'center',flex:1}}><AppText style={s.rowLabel}>{label}</AppText><InfoButton label={label}/></View><AppText style={s.value}>{value}</AppText></View>;
 const pages=['home','chart','ai','watchlist','settings'],labels=[t.home,t.chart,t.ai,'SCandle Engine',t.settings];
 const liveCandles=marketAnalysis?.candles||[];
 const chartScreenActive=page==='chart';
 const chartQuoteKey=selectedIndex==='NIFTY'?'NIFTY 50':selectedIndex==='BANKNIFTY'?'BANK NIFTY':selectedIndex;
 const chartQuote=marketQuotes?.[chartQuoteKey]||null;
 const chartTick=latestStreamTicks.current?.[chartQuoteKey]||null;
 const chartTickFresh=!!(chartTick&&Date.now()-chartTick.receivedAt<20000);
 const chartLivePrice=Number(chartQuote?.last_price);
 const chartHasLivePrice=Number.isFinite(chartLivePrice)&&chartLivePrice>0;
 const visibleCandles=useMemo(()=>chartScreenActive?liveCandles.slice(-45).map((c,i,a)=>{if(i!==a.length-1||!chartHasLivePrice)return c;return {...c,high:Math.max(Number(c.high)||chartLivePrice,chartLivePrice),low:Math.min(Number(c.low)||chartLivePrice,chartLivePrice),close:chartLivePrice};}):[],[chartScreenActive,liveCandles,chartHasLivePrice,chartLivePrice]);
 const chartSelectedIndex=selectedChartCandleIndex===null?Math.max(0,visibleCandles.length-1):Math.min(selectedChartCandleIndex,Math.max(0,visibleCandles.length-1));
 const chartSelectedCandle=visibleCandles[chartSelectedIndex]||null;
 const chartGeometry=useMemo(()=>{
  if(!chartScreenActive)return {candleMin:0,candleMax:1,candleRange:1,chartLiveY:null,chartScaleValues:[1,0.75,0.5,0.25,0]};
  const chartRawMin=visibleCandles.length?Math.min(...visibleCandles.map(c=>Number(c.low)||Infinity),chartHasLivePrice?chartLivePrice:Infinity):chartHasLivePrice?chartLivePrice*0.999:0;
  const chartRawMax=visibleCandles.length?Math.max(...visibleCandles.map(c=>Number(c.high)||0),chartHasLivePrice?chartLivePrice:0):chartHasLivePrice?chartLivePrice*1.001:1;
  const chartPadding=Math.max((chartRawMax-chartRawMin)*0.06,Math.abs(chartRawMax||chartRawMin||1)*0.00015);
  const candleMin=chartRawMin-chartPadding,candleMax=chartRawMax+chartPadding,candleRange=Math.max(candleMax-candleMin,0.000001);
  return {candleMin,candleMax,candleRange,chartLiveY:chartHasLivePrice&&visibleCandles.length?Math.max(0,Math.min(145,((candleMax-chartLivePrice)/candleRange)*145)):null,chartScaleValues:Array.from({length:5},(_,i)=>candleMax-(candleRange*i/4))};
 },[chartScreenActive,visibleCandles,chartHasLivePrice,chartLivePrice]);
 const {candleMin,candleMax,candleRange,chartLiveY,chartScaleValues}=chartGeometry;
 const volumeStats=useMemo(()=>{if(!chartScreenActive)return {max:1,latest:null,sma:null,spike:false,signal:'NO VOLUME CONFIRMATION',values:[]};const values=visibleCandles.map(c=>Number(c.volume)).filter(v=>Number.isFinite(v)&&v>=0);const recent=values.slice(-20);const sma=recent.length===20?recent.reduce((sum,v)=>sum+v,0)/20:null;const latest=Number(chartSelectedCandle?.volume);const valid=Number.isFinite(latest)&&latest>=0;const spike=valid&&sma!==null&&sma>0&&latest>=sma*1.5;const direction=chartSelectedCandle&&Number(chartSelectedCandle.close)>=Number(chartSelectedCandle.open)?'BULLISH':'BEARISH';return {max:Math.max(1,...values),latest:valid?latest:null,sma,spike,signal:spike?direction+' VOLUME CONFIRMATION':'NO VOLUME CONFIRMATION',values};},[chartScreenActive,visibleCandles,chartSelectedCandle]);
 const chartCandleGeometry=useMemo(()=>chartScreenActive?visibleCandles.map((c,i)=>{const up=Number(c.close)>=Number(c.open);const top=((candleMax-Number(c.high))/candleRange)*145;const height=Math.max(2,((Number(c.high)-Number(c.low))/candleRange)*145);const bodyHeight=Math.max(2,(Math.abs(Number(c.close)-Number(c.open))/candleRange)*145);const bodyTop=((candleMax-Math.max(Number(c.open),Number(c.close)))/candleRange)*145;const width=Math.max(3,Math.min(8,260/Math.min(45,visibleCandles.length)));const validVolume=Number.isFinite(Number(c.volume))&&Number(c.volume)>=0;return {key:c.time||i,index:i,up,top:Math.max(0,top),height:Math.max(2,height),bodyHeight,bodyTop:Math.max(0,bodyTop),width,active:i===chartSelectedIndex,volumeHeight:validVolume?Math.max(2,(Number(c.volume)/volumeStats.max)*40):0};}):[],[chartScreenActive,visibleCandles,candleMax,candleRange,chartSelectedIndex]);
 const chartFmt=value=>value===null||value===undefined||!Number.isFinite(Number(value))?'--':Number(value).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
 const chartTime=value=>{if(value===null||value===undefined)return '--';const numeric=Number(value);if(Number.isFinite(numeric)&&numeric>1000000000)return new Date(numeric<1000000000000?numeric*1000:numeric).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});return String(value);};
 const CandleChart=()=> <View style={s.chartPanel}>
  <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between',marginBottom:8}}>
   <View style={{minWidth:'28%',paddingVertical:3}}><AppText style={s.chartCaption}>LIVE LTP</AppText><AppText style={{fontSize:18,fontWeight:'900',color:chartHasLivePrice?accent:fg}}>{chartFmt(chartHasLivePrice?chartLivePrice:chartSelectedCandle?.close)}</AppText><AppText style={{fontSize:10,color:Number(chartQuote?.change)>=0?green:'#F06B72'}}>{chartQuote?.change!==null&&chartQuote?.change!==undefined?(Number(chartQuote.change)>=0?'+':'')+chartFmt(chartQuote.change)+' ('+chartFmt(chartQuote.change_percent)+'%)':'--'}</AppText></View>
   {['open','high','low','close'].map((key,i)=><View key={key} style={{minWidth:'16%',paddingVertical:3}}><AppText style={s.chartCaption}>{['O','H','L','C'][i]}</AppText><AppText style={{fontSize:12,fontWeight:'800',color:key==='high'?green:key==='low'?'#F06B72':fg}}>{chartFmt(chartSelectedCandle?.[key])}</AppText></View>)}
  </View>
  <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:6}}><AppText style={s.chartCaption}>SELECTED CANDLE • {chartTime(chartSelectedCandle?.time)}</AppText><AppText style={[s.chartCaption,{color:chartTickFresh?green:muted}]}>{chartTickFresh?'● TICK LIVE':'PRICE SCALE'}</AppText></View>
  <View style={{height:145,flexDirection:'row',position:'relative'}}>
   <View style={{width:'82%',height:145,position:'relative',overflow:'hidden'}}>
    {[0,1,2,3,4].map(i=><View key={'grid'+i} style={[s.chartGrid,{top:i*36.25}]}/>)}
    {chartLiveY!==null?<View pointerEvents="none" style={{position:'absolute',left:0,right:0,top:chartLiveY,height:1.5,backgroundColor:accent,zIndex:3,opacity:0.95}}/>:null}
    {visibleCandles.length?<View style={s.candleRow}>{chartCandleGeometry.map(bar=><TouchableOpacity key={bar.key} activeOpacity={0.75} onPress={()=>setSelectedChartCandleIndex(bar.index)} style={{width:bar.width,height:145,position:'relative',alignItems:'center',justifyContent:'flex-start'}}><View style={{position:'absolute',top:0,bottom:0,width:1,backgroundColor:bar.active?accent:'transparent'}}/><View style={{position:'absolute',top:bar.top,height:bar.height,width:1.5,backgroundColor:bar.up?green:'#F06B72'}}/><View style={{position:'absolute',top:bar.bodyTop,height:bar.bodyHeight,width:bar.width,backgroundColor:bar.up?green:'#F06B72',borderRadius:1,borderWidth:bar.active?1:0,borderColor:fg}}/></TouchableOpacity>)}</View>:<View style={{height:145,alignItems:'center',justifyContent:'center'}}><AppText style={s.settingDesc}>{analysisStatus==='loading'?'Loading verified candles...':analysisStatus==='error'?'Candle data unavailable':'Waiting for verified candle data'}</AppText></View>}
   </View>
   <View style={{width:'18%',height:145,justifyContent:'space-between',paddingLeft:5}}>
    {chartScaleValues.map((v,i)=><AppText key={'scale'+i} numberOfLines={1} style={{fontSize:9,color:muted,textAlign:'right'}}>{chartFmt(v)}</AppText>)}
    {chartLiveY!==null?<View pointerEvents="none" style={{position:'absolute',right:0,top:Math.max(0,Math.min(127,chartLiveY-9)),backgroundColor:accent,borderRadius:3,paddingHorizontal:3,paddingVertical:2,zIndex:5}}><AppText style={{fontSize:9,fontWeight:'900',color:'#07110A'}}>{chartFmt(chartLivePrice)}</AppText></View>:null}
   </View>
  </View>
  <View style={s.split}><AppText style={s.chartCaption}>{liveCandles.length+' verified candles • '+selectedIndex}</AppText><AppText style={s.chartCaption}>{analysisStatus==='live'?'FYERS '+(chartTickFresh?'TICK LIVE':'LIVE DATA'):analysisStatus.toUpperCase()}</AppText></View>
  <View style={{marginTop:8,borderTopWidth:1,borderTopColor:accent+'33',paddingTop:7}}>
   <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:5}}><AppText style={s.chartCaption}>VOLUME BARS • SMA 20</AppText><AppText style={[s.chartCaption,{color:volumeStats.spike?accent:muted}]}>{volumeStats.latest===null?'VOLUME N/A':'VOL '+Math.round(volumeStats.latest).toLocaleString('en-IN')+' • SMA20 '+(volumeStats.sma===null?'N/A':Math.round(volumeStats.sma).toLocaleString('en-IN'))}</AppText></View>
   <View style={{height:42,flexDirection:'row',alignItems:'flex-end',justifyContent:'space-around',paddingHorizontal:3}}>{chartCandleGeometry.map(bar=><View key={'vol-'+bar.key} style={{width:bar.width,height:bar.volumeHeight,backgroundColor:bar.up?green:'#F06B72',borderRadius:1,opacity:bar.active?1:0.72}}/>)}</View>
   <View style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><AppText style={[s.chartCaption,{color:volumeStats.spike&&volumeStats.signal.startsWith('BULLISH')?green:muted}]}>{volumeStats.sma===null?'Need 20 valid candles':volumeStats.spike?volumeStats.signal:'Normal / unconfirmed volume'}</AppText><AppText style={s.chartCaption}>{volumeStats.spike?'≥1.5× SMA20':'Spike threshold 1.5× SMA20'}</AppText></View>
  </View>
 </View>;
 const content=page==='home'?<>
  <Card title={t.market} extra={<View style={{alignItems:'flex-end'}}><Animated.Text style={{fontSize:11*fontScale,fontFamily:FONT_FAMILY_MAP[selectedFont]||'sans-serif',fontWeight:'900',color:'#FF3030',opacity:livePulse}}>● {quoteStatus==='live'?'FYERS LIVE':quoteStatus==='error'?'FEED UNAVAILABLE':'WAITING FOR DATA'}</Animated.Text><View style={{flexDirection:'row',alignItems:'center',gap:6,marginTop:3}}><Animated.Text style={{fontSize:9*fontScale,fontFamily:FONT_FAMILY_MAP[selectedFont]||'sans-serif',fontWeight:'800',color:webSocketEnabled?'#FF3030':'#8A9290',opacity:webSocketEnabled?livePulse:1}}>● WebSocket: {webSocketEnabled?String(streamStatus).toUpperCase():'OFF'}</Animated.Text><Switch value={webSocketEnabled} onValueChange={toggleWebSocket} trackColor={{false:'#555B58',true:'#167A43'}} thumbColor={webSocketEnabled?'#39FF14':'#D5DAD7'} /></View></View>}><View style={s.marketGrid}>{HOME_MARKET_INDICES.filter(x=>{const key=x==='NIFTY 50'?'NIFTY':x==='BANK NIFTY'?'BANKNIFTY':x;return key==='NIFTY'||indexSubscriptionEnabled[key]!==false;}).map((x,i)=>{const q=marketQuotes[x];const key=x==='NIFTY 50'?'NIFTY':x==='BANK NIFTY'?'BANKNIFTY':x;return <View key={x} style={[s.marketCard,{borderColor:selectedIndex===key?accent:accent+'35'},i===3?{width:'100%'}:null]}><AppText style={s.marketName}>{x}</AppText><AppText style={s.marketValue}>{q&&q.last_price!=null?Number(q.last_price).toFixed(2):'--'}</AppText><AppText style={s.marketChange}>{q?((Number(q.change)>=0?'+':'')+Number(q.change||0).toFixed(2)+' ('+Number(q.change_percent||0).toFixed(2)+'%)'):'No verified quote available'}</AppText></View>})}</View></Card>
 <Card title="EXPLORE VGROW"><View style={s.marketGrid}>{HOME_EXPLORE_ITEMS.map(item=><TouchableOpacity key={item.id} onPress={()=>setPage(item.id)} style={[s.marketCard,{minHeight:100}]}><AppText style={[s.marketValue,{fontSize:22,color:accent,marginTop:0}]}>{item.symbol}</AppText><View style={{flexDirection:"row",alignItems:"center",flexWrap:"wrap"}}><AppText style={[s.marketName,{marginTop:7}]}>{item.name}</AppText><InfoButton label={item.name}/></View><AppText style={s.marketChange}>{item.desc}</AppText><AppText style={[s.accent,{fontSize:10,marginTop:7}]}>OPEN SECTION →</AppText></TouchableOpacity>)}</View></Card>
 </>:page==='chart'?<>
 <Card title="CANDLESTICK CHART" extra={<AppText style={analysisStatus==='live'?s.green:s.accent}>● {analysisStatus==='live'?'FYERS LIVE':analysisStatus.toUpperCase()}</AppText>}>{CandleChart()}<AppText style={s.eyebrow}>TIMEFRAME</AppText><View style={s.wrap}>{CHART_TIMEFRAMES.map(([label,value])=><TouchableOpacity key={value} onPress={()=>setAnalysisResolution(value)} style={[s.chip,{borderColor:analysisResolution===value?accent:'#77847755',backgroundColor:analysisResolution===value?accent+'20':'transparent'}]}><AppText style={[s.chipText,{color:analysisResolution===value?accent:fg}]}>{label}</AppText></TouchableOpacity>)}</View></Card>
  <Card title="NEXT CANDLE PROBABILITY" extra={<View style={{alignItems:'flex-end'}}><AppText style={{fontSize:10,fontWeight:'900',color:accent}}>5M SCANDLE ENGINE</AppText><AppText style={{fontSize:9,fontWeight:'900',color:scandleProbability?.status==='READY'?green:muted,marginTop:3}}>STATUS: {scandleProbability?.status||'PENDING'}</AppText></View>}>
   <AppText style={[s.settingDesc,{marginBottom:12}]}>SCandle Engine • 5M Trend / Candle Probability</AppText>
   <View style={{flexDirection:'row',gap:10}}>
    <View style={{flex:1,backgroundColor:'#20C77912',borderWidth:1,borderColor:green+'55',borderRadius:12,padding:12}}>
     <AppText style={{fontSize:11,fontWeight:'900',color:green}}>▲ BULLISH</AppText>
     <AppText style={{fontSize:28,fontWeight:'900',color:green,marginTop:5}}>{nextCandleBull===null?'--':nextCandleBull+'%'}</AppText>
     <View style={{height:9,backgroundColor:'#20C77925',borderRadius:8,overflow:'hidden',marginTop:9}}><View style={{height:9,width:(nextCandleBull===null?0:nextCandleBull)+'%',backgroundColor:green,borderRadius:8}}/></View>
     <AppText style={[s.settingDesc,{marginTop:7}]}>Green candle probability</AppText>
    </View>
    <View style={{flex:1,backgroundColor:'#F06B7212',borderWidth:1,borderColor:'#F06B7255',borderRadius:12,padding:12}}>
     <AppText style={{fontSize:11,fontWeight:'900',color:'#F06B72'}}>▼ BEARISH</AppText>
     <AppText style={{fontSize:28,fontWeight:'900',color:'#F06B72',marginTop:5}}>{nextCandleBear===null?'--':nextCandleBear+'%'}</AppText>
     <View style={{height:9,backgroundColor:'#F06B7225',borderRadius:8,overflow:'hidden',marginTop:9}}><View style={{height:9,width:(nextCandleBear===null?0:nextCandleBear)+'%',backgroundColor:'#F06B72',borderRadius:8}}/></View>
     <AppText style={[s.settingDesc,{marginTop:7}]}>Red candle probability</AppText>
    </View>
   </View>
   <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',borderTopWidth:1,borderTopColor:accent+'35',marginTop:13,paddingTop:10}}>
    <AppText style={s.settingDesc}>PROBABILITY DISTRIBUTION • TOTAL {nextCandleBull===null?'--':'100%'}</AppText>
    <AppText style={s.settingDesc}>Calculation {scandleProbability?.status==='READY'?'COMPLETE':scandleProbability?.status||'PENDING'}</AppText>
   </View>
   <AppText style={[s.settingDesc,{marginTop:7}]}>Source: Existing FYERS 5M candle snapshot • {scandleProbability?.source_candle_time??'Timestamp unavailable'}</AppText>
   <AppText style={[s.settingDesc,{textAlign:'right',marginTop:4,color:accent,fontWeight:'900'}]}>Vgrowth AI Engine • Quant Radar</AppText>
   <AppText style={[s.settingDesc,{marginTop:8}]}>Results are calculated by SCandle Engine from supplied 5M OHLCV history using candle body/wicks, EMA/VWAP trend, RVOL, RSI and ADX. No separate feed or WebSocket is used.</AppText>
  </Card>
  <Card title={t.sentiment}><View style={s.split}><AppText style={s.rowLabel}>MARKET SENTIMENT</AppText><AppText style={[s.value,{color:centralSentimentLabel==='BULLISH'?green:centralSentimentLabel==='BEARISH'?'#F06B72':accent}]}>{centralSentimentLabel}</AppText></View><View style={{flexDirection:'row',height:9,borderRadius:8,overflow:'hidden',marginTop:9}}><View style={{width:sentimentBull+'%',backgroundColor:green}}/><View style={{flex:1,backgroundColor:'#F06B72'}}/></View><View style={s.split}><AppText style={s.settingDesc}>Bullish {sentimentReady?sentimentBull+'%':'--'}</AppText><AppText style={s.settingDesc}>Bearish {sentimentReady?sentimentBear+'%':'--'}</AppText></View><AppText style={s.settingDesc}>{sentimentReady?breadthQuotes.length+' live indices • based on FYERS price change':'Waiting for verified live index quotes.'}</AppText></Card>
 <Card title="AI BREAKOUT RADAR" extra={<AppText style={radarDisplayStatus==='active'?s.green:s.accent}>{radarDisplayStatus==='active'?'● CONFIRMED':radarDisplayStatus==='checked'?'● CHECKED • NO SIGNAL':'● WAITING FOR DATA'}</AppText>}>
  <AppText style={[s.settingDesc,{marginBottom:4}]}>Radar Scan • {selectedIndex} • 5m Central Engine candles</AppText>
  <View style={{alignItems:'center',justifyContent:'center',paddingVertical:4}}>
   <Svg width="100%" height={292} viewBox="0 0 320 292">
    <Circle cx="160" cy="146" r="112" stroke={accent+'88'} strokeWidth="2" fill={accent+'08'}/>
    <Circle cx="160" cy="146" r="84" stroke={accent+'70'} strokeWidth="1.5" fill="none"/>
    <Circle cx="160" cy="146" r="56" stroke={accent+'65'} strokeWidth="1.5" fill="none"/>
    <Circle cx="160" cy="146" r="28" stroke={accent+'55'} strokeWidth="1.5" fill="none"/>
    <Line x1="48" y1="146" x2="272" y2="146" stroke={accent+'70'} strokeWidth="1.2"/>
    <Line x1="160" y1="34" x2="160" y2="258" stroke={accent+'70'} strokeWidth="1.2"/>
    <Line x1="160" y1="146" x2={radarActiveSignal==='REAL BREAKOUT'?160-78:radarActiveSignal==='BULL TRAP'?160+78:radarActiveSignal==='FAKE BREAKOUT'?160-78:radarActiveSignal==='BEARISH TRAP'?160+78:160} y2={radarActiveSignal==='REAL BREAKOUT'?146-78:radarActiveSignal==='BULL TRAP'?146-78:radarActiveSignal==='FAKE BREAKOUT'?146+78:radarActiveSignal==='BEARISH TRAP'?146+78:146} stroke={radarActiveSignal?'#21B987':accent} strokeWidth="3" opacity={radarActiveSignal?0.9:0.25}/>
<Circle cx={160-78*(radarSignals[0]?.score||0)/100*0.707} cy={146-78*(radarSignals[0]?.score||0)/100*0.707} r={radarSignals[0]?.active?15:8} fill="#20B879" opacity="0.95"/>
    {radarSignals[0]?.active && (<Circle cx={160-78*(radarSignals[0].score||0)/100*0.707} cy={146-78*(radarSignals[0].score||0)/100*0.707} r="23" stroke="#20B879" strokeWidth="3" fill="none"/>)}
    <Circle cx={160-78*(radarSignals[1]?.score||0)/100*0.707} cy={146+78*(radarSignals[1]?.score||0)/100*0.707} r={radarSignals[1]?.active?15:8} fill="#E5A51A"/>
    {radarSignals[1]?.active && (<Circle cx={160-78*(radarSignals[1].score||0)/100*0.707} cy={146+78*(radarSignals[1].score||0)/100*0.707} r="23" stroke="#E5A51A" strokeWidth="3" fill="none"/>)}
    <Circle cx={160+78*(radarSignals[2]?.score||0)/100*0.707} cy={146-78*(radarSignals[2]?.score||0)/100*0.707} r={radarSignals[2]?.active?15:8} fill="#E34D55"/>
    {radarSignals[2]?.active && (<Circle cx={160+78*(radarSignals[2].score||0)/100*0.707} cy={146-78*(radarSignals[2].score||0)/100*0.707} r="23" stroke="#E34D55" strokeWidth="3" fill="none"/>)}
    <Circle cx={160+78*(radarSignals[3]?.score||0)/100*0.707} cy={146+78*(radarSignals[3]?.score||0)/100*0.707} r={radarSignals[3]?.active?15:8} fill="#22B8CF"/>
    {radarSignals[3]?.active && (<Circle cx={160+78*(radarSignals[3].score||0)/100*0.707} cy={146+78*(radarSignals[3].score||0)/100*0.707} r="23" stroke="#22B8CF" strokeWidth="3" fill="none"/>)}
    <SvgText x="160" y="18" fill={muted} fontSize="10" textAnchor="middle">0</SvgText><SvgText x="285" y="150" fill={muted} fontSize="10" textAnchor="middle">90</SvgText><SvgText x="160" y="282" fill={muted} fontSize="10" textAnchor="middle">180</SvgText><SvgText x="34" y="150" fill={muted} fontSize="10" textAnchor="middle">270</SvgText>
    <SvgText x="8" y="48" fill="#20B879" fontSize="10" fontWeight="bold">REAL BREAKOUT</SvgText>
    <SvgText x="8" y="61" fill="#20B879" fontSize="10">{(radarSignals[0]?.score??0)+'/100 • '+(radarSignals[0]?.status||'PENDING')}</SvgText>
    <SvgText x="211" y="48" fill="#E34D55" fontSize="10" fontWeight="bold">BULL TRAP</SvgText>
    <SvgText x="211" y="61" fill="#E34D55" fontSize="10">{(radarSignals[2]?.score??0)+'/100 • '+(radarSignals[2]?.status||'PENDING')}</SvgText>
    <SvgText x="8" y="235" fill="#E5A51A" fontSize="10" fontWeight="bold">FAKE BREAKOUT</SvgText>
    <SvgText x="8" y="248" fill="#E5A51A" fontSize="10">{(radarSignals[1]?.score??0)+'/100 • '+(radarSignals[1]?.status||'PENDING')}</SvgText>
    <SvgText x="211" y="235" fill="#22B8CF" fontSize="10" fontWeight="bold">BEARISH TRAP</SvgText>
    <SvgText x="211" y="248" fill="#22B8CF" fontSize="10">{(radarSignals[3]?.score??0)+'/100 • '+(radarSignals[3]?.status||'PENDING')}</SvgText>
   </Svg>
  </View>
  <View style={{borderTopWidth:1,borderTopColor:accent+'35',paddingTop:10,marginTop:2}}>
   <Row label="Radar status" value={radarDisplayStatus==='active'?'ACTIVE SIGNAL':radarDisplayStatus==='checked'?'CHECKED • NO SIGNAL':'WAITING FOR VERIFIED 5M DATA'}/>
   {(breakoutRadar?.axes||[]).map(axis=><View key={'radar-axis-'+axis.label}><Row label={axis.label} value={axis.value===null?'UNAVAILABLE':axis.value+'/100 score'}/><AppText style={[s.settingDesc,{paddingLeft:8,marginTop:-3}]}>{axis.detail}</AppText></View>)}
   <AppText style={s.settingDesc}>{breakoutRadar?.reason||centralDecisionError||'Waiting for verified 5-minute candle data.'}</AppText>
    {radarSignals.map((signal,i)=><View key={'radar-signal-reason-'+i} style={{paddingVertical:5,borderTopWidth:1,borderTopColor:accent+'22'}}><Row label={signal.name||['REAL BREAKOUT','FAKE BREAKOUT','BULL TRAP','BEARISH TRAP'][i]} value={signal.status||'PENDING'}/><AppText style={[s.settingDesc,{paddingLeft:8}]}>{signal.reason||'Waiting for Central Engine verification.'}</AppText></View>)}
    {breakoutRadar?.diagnostics?<AppText style={s.settingDesc}>Completed 5m candles: {breakoutRadar.diagnostics.candles_received??'--'} / 50 • ATR(14): {breakoutRadar.diagnostics.atr_ready?'READY':'ZERO / UNAVAILABLE'} • Volume: {breakoutRadar.diagnostics.volume_baseline_ready?'READY':'UNAVAILABLE'} • PCR: {breakoutRadar.diagnostics.pcr_ready?'READY':'UNAVAILABLE'}</AppText>:null}
   <Row label="MaxScore / SecondScore / Margin" value={breakoutRadar?.max_score!==undefined?breakoutRadar.max_score+' / '+breakoutRadar.second_score+' / '+breakoutRadar.score_margin:'--'}/>
   <Row label="Active signal" value={radarActiveSignal||'None • Standby'}/>
   <Row label="Resistance / Support" value={centralBreakoutRadar?.resistance!=null&&centralBreakoutRadar?.support!=null?Number(centralBreakoutRadar.resistance).toFixed(2)+' / '+Number(centralBreakoutRadar.support).toFixed(2):'--'}/>
   <Row label="Trade Entry" value={radarTradeOpportunity?.entry!=null?Number(radarTradeOpportunity.entry).toFixed(2):'--'}/>
   <Row label="Stop-Loss" value={radarTradeOpportunity?.stop_loss!=null?Number(radarTradeOpportunity.stop_loss).toFixed(2):'--'}/>
   <Row label="Target" value={radarTradeOpportunity?.target!=null?Number(radarTradeOpportunity.target).toFixed(2):radarTradeOpportunity?.target_reason||'--'}/>
  </View>
 </Card>
 <Card title="SMART AI TRADE DECISION" extra={<AppText style={tradeDecisionReady?s.green:s.accent}>{tradeDecisionReady?'AI + OPTION CHAIN':'DATA PENDING'}</AppText>}><AppText style={{fontSize:26,fontWeight:"900",color:homeTradeDecision==='BUY CE'?green:homeTradeDecision==='BUY PE'?'#F06B72':accent,textAlign:"center",padding:8}}>{homeTradeDecision}</AppText><AppText style={s.settingDesc}>{homeTradeReason} Read-only signal; no orders are placed.</AppText><Row label="Market bias" value={aiReady?aiValue(aiAnalysis.market_bias):'--'}/><Row label="Direction" value={aiReady?aiValue(aiAnalysis.direction):'--'}/><Row label="Option-chain PCR" value={livePcr===null?'--':livePcr.toFixed(3)}/><Row label="Breakout / breakdown" value={aiReady?aiValue(centralBreakoutStatus):'--'}/><Row label="Support / resistance" value={aiReady?showMetric(centralSupport)+' / '+showMetric(centralResistance):'--'}/><Row label="AI confidence (heuristic)" value={aiReady?aiValue(aiAnalysis.confidence)+'%':'--'}/><Row label="Risk" value={riskScore===null?'--':aiValue(aiAnalysis.risk_level)}/></Card><Card title="AI ANALYSIS" extra={<AppText style={aiReady?s.green:s.accent}>{aiReady?'FYERS LIVE':'DATA PENDING'}</AppText>}><Row label="Market direction" value={aiReady?aiValue(aiAnalysis.direction):'--'}/><Row label="Next candle UP probability" value={aiReady?aiValue(aiAnalysis.next_candle_up_probability)+'%':'--'}/><Row label="Next candle DOWN probability" value={aiReady?aiValue(aiAnalysis.next_candle_down_probability)+'%':'--'}/><Row label="AI confidence" value={aiReady?aiValue(aiAnalysis.confidence)+'%':'--'}/><View style={s.split}><AppText style={s.rowLabel}>RISK METER</AppText><AppText style={s.accent}>{riskScore===null?'WAITING FOR DATA':riskLevel+' • '+Math.round(riskScore)+'/100'}</AppText></View><View style={s.barTrack}><View style={[s.barFill,{width:riskScore===null?'0%':riskScore+'%'}]}/></View></Card>
 <Card title={t.indicators}><View style={s.marketGrid}>{[{name:'RSI',value:showMetric(analysisIndicators.rsi14)},{name:'MACD',value:showMetric(analysisIndicators.macd,4)},{name:'VWAP',value:showMetric(analysisIndicators.vwap)},{name:'EMA 20 / 50',value:showMetric(analysisIndicators.ema20)+' / '+showMetric(analysisIndicators.ema50)},{name:'SUPERTREND',value:showMetric(analysisIndicators.supertrend)},{name:'VOLUME',value:showMetric(analysisIndicators.volume,0)}].map(x=><View key={x.name} style={{width:'48%',paddingVertical:9}}><View style={{flexDirection:"row",alignItems:"center"}}><AppText style={s.rowLabel}>{x.name}</AppText><InfoButton label={x.name}/></View><AppText style={[s.value,{marginTop:5}]}>{x.value}</AppText></View>)}</View></Card>


 </>:page==='ai'?<>
 <Card title="AI MARKET ANALYSIS" extra={<AppText style={aiReady?s.green:s.accent}>{aiReady?'LIVE':'PENDING'}</AppText>}><Row label="Market bias" value={aiValue(centralDecision?.tool_contexts?.trend_detection?.signal||centralDecision?.market_bias||aiAnalysis.market_bias)}/><Row label="Market direction" value={aiValue(aiAnalysis.direction)}/><Row label="Breakout / breakdown" value={aiValue(centralBreakoutStatus)}/><Row label="Next 5 minute outlook" value={aiValue(aiAnalysis.next_5m_outlook)}/><Row label="Next candle UP probability" value={aiReady?aiValue(aiAnalysis.next_candle_up_probability)+'%':'--'}/><Row label="Next candle DOWN probability" value={aiReady?aiValue(aiAnalysis.next_candle_down_probability)+'%':'--'}/><Row label="AI confidence (heuristic)" value={aiReady?aiValue(aiAnalysis.confidence)+'%':'--'}/><Row label="Risk score" value={centralRiskScore!==null&&centralRiskScore!==undefined?aiValue(centralRiskScore)+'/100 • '+aiRiskLevel(centralRiskScore):'--'}/><Row label="Bull trap" value={aiReady?(aiAnalysis.bull_trap?'DETECTED':'Not detected'):'--'}/><Row label="Bear trap" value={aiReady?(aiAnalysis.bear_trap?'DETECTED':'Not detected'):'--'}/><Row label="Option chain OI / IV" value={aiValue(aiAnalysis.option_chain_status)}/><Row label="CE / PE decision" value={homeTradeDecision}/><Row label="Central Engine reason" value={centralDecision?.smart_trade_reason||"Waiting for central decision context"}/><AppText style={s.settingDesc}>Rule-based scoring from verified FYERS candles. Probabilities are heuristic estimates, not calibrated forecasts. {aiAnalysis.trade_signal_note||'Waiting for verified data.'}</AppText></Card>
<Card title="AI REASONS">{(aiAnalysis.reasons||[]).length?(aiAnalysis.reasons||[]).map((reason,i)=><Row key={i} label={'• '+reason}/>):<AppText style={s.settingDesc}>Reasons will appear after verified candle analysis is available.</AppText>}</Card>


 </>:page==='scalping'?<>
 <Card title="SMART AI SCALPING ENGINE" extra={<AppText style={smartScalpDecision?.status==='ready'?s.green:s.accent}>{smartScalpDecision?.status==='ready'?'● READY':'● NO TRADE ZONE'}</AppText>}>
  <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:8}}>
   <View style={{flex:1}}><AppText style={{fontSize:19,fontWeight:'900',color:fg}}>AI Smart Scalping</AppText><AppText style={s.settingDesc}>INTELLIGENT MODE • AI AUTOMATIC STRIKE • MULTI-TIMEFRAME</AppText></View>
   <View style={{backgroundColor:card,borderRadius:12,padding:10,borderWidth:1,borderColor:accent+'66'}}><AppText style={{fontSize:11,color:green,fontWeight:'900'}}>● {quoteStatus==='live'?'LIVE':'DATA STATUS'}</AppText><AppText style={{fontSize:17,color:fg,fontWeight:'900'}}>{selectedIndex}</AppText><AppText style={{fontSize:12,color:fg}}>{showMetric(scalpSpot)}</AppText></View>
  </View>
  <Row label="Option chain" value={optionChainStatus==='live'?'FYERS LIVE':optionChainStatus.toUpperCase()}/>
  <Row label="Nearest expiry" value={String(optionExpiry)}/>
  <Row label="PCR / Max Pain" value={optionFmt(optionSummary.pcr,3)+' / '+optionFmt(optionSummary.max_pain)}/>
 </Card> <Card title="AI AUTOMATIC STRIKE SELECTION">
  <Row label="Strike selection" value="AI AUTOMATIC"/>
  <Row label="Required timeframes" value="1m Entry + 3m Trend Filter"/><Row label="1m entry snapshot" value={Array.isArray(smartScalpTimeframes?.['1'])?String(smartScalpTimeframes['1'].length)+' candles':'UNAVAILABLE'}/><Row label="3m trend snapshot" value={Array.isArray(smartScalpTimeframes?.['3'])?String(smartScalpTimeframes['3'].length)+' candles':'UNAVAILABLE'}/>
  <AppText style={s.eyebrow}>AI STRIKE & GREEK PROFIT OPTIMIZER • BOTH SIDES</AppText>
  {['CE','PE'].map(side=>{const localPick=side==='CE'?aiStrikeCE:aiStrikePE;const pick=smartScalpDecision?.best_picks?.[side]||(localPick?{status:'ready',contract:localPick.row,reason:'Central response pending • local verified snapshot score '+localPick.score+'/100'}:null);const contract=pick?.contract;return <View key={'best-pick-'+side} style={{borderWidth:1,borderColor:accent+'55',borderRadius:12,padding:10,marginBottom:8}}><AppText style={{color:accent,fontWeight:'900',fontSize:13}}>{side} • {pick?.status==='ready'?'BEST PICK':'PENDING'}</AppText><Row label="Strike / Premium" value={contract?String(contract.strike_price)+' / '+showMetric(contract.ltp):'--'}/><Row label="Delta / Gamma" value={contract?showMetric(contract.delta,3)+' / '+showMetric(contract.gamma,4):'--'}/><Row label="Theta / Vega" value={contract?showMetric(contract.theta,3)+' / '+showMetric(contract.vega,3):'--'}/><Row label="IV / OI Change" value={contract?showMetric(contract.iv,2)+' / '+showMetric(contract.oi_change,0):'--'}/><Row label="Volume / OI" value={contract?showMetric(contract.volume,0)+' / '+showMetric(contract.oi,0):'--'}/>{pick?.status!=='ready'?<AppText style={s.settingDesc}>{pick?.reason||'Waiting for verified live option-chain data.'}</AppText>:null}</View>;})}
  <Row label="Engine signal" value={smartScalpDecision?.signal||'WAIT'}/>
  <Row label="Selected contract" value={smartScalpDecision?.selected_contract?String(smartScalpDecision.selected_contract.strike_price)+' '+smartScalpDecision.selected_contract.option_type:'--'}/>
  <Row label="Trade Quality Score" value={smartScalpDecision?.trade_quality_score!==null&&smartScalpDecision?.trade_quality_score!==undefined?String(smartScalpDecision.trade_quality_score)+'/100':'--'}/>
  <Row label="Entry / Stop Loss" value={smartScalpDecision?.entry!==null&&smartScalpDecision?.entry!==undefined?showMetric(smartScalpDecision.entry)+' / '+showMetric(smartScalpDecision.stop_loss):'--'}/>
  <Row label="Target 1 / Target 2" value={smartScalpDecision?.target_1!==null&&smartScalpDecision?.target_1!==undefined?showMetric(smartScalpDecision.target_1)+' / '+showMetric(smartScalpDecision.target_2):'--'}/>
  {(smartScalpDecision?.reasons||['Waiting for verified multi-timeframe inputs.']).map((reason,index)=><AppText key={'scalp-reason-'+index} style={s.settingDesc}>• {reason}</AppText>)}
  <AppText style={s.settingDesc}>No Trade Zone is enabled. The Engine requires valid 1m entry and 3m trend candles, Central Engine confirmation, a fresh live option chain, confirming OI and complete contract Greeks. Check the reasons above for any missing input.</AppText>
 </Card>
 <Card title="SMART AI ENGINE DECISION" extra={<AppText style={smartScalpDecision?.status==='ready'?s.green:s.accent}>{smartScalpDecision?.status==='ready'?'● VERIFIED SETUP':'● WAIT'}</AppText>}>
  <AppText style={{fontSize:27,fontWeight:'900',color:smartScalpDecision?.signal==='BUY CE'?green:smartScalpDecision?.signal==='BUY PE'?'#F06B72':accent,textAlign:'center',paddingVertical:12}}>{smartScalpDecision?.signal||'WAIT'}</AppText>
  <Row label="AI selected contract" value={smartScalpDecision?.selected_contract?String(smartScalpDecision.selected_contract.strike_price)+' '+smartScalpDecision.selected_contract.option_type:'--'}/>
  <Row label="Trade Quality Score" value={smartScalpDecision?.trade_quality_score!==null&&smartScalpDecision?.trade_quality_score!==undefined?String(smartScalpDecision.trade_quality_score)+'/100':'--'}/>
  <Row label="Market bias" value={smartScalpDecision?.direction||'PENDING'}/>
  <Row label="Entry / Stop Loss" value={smartScalpDecision?.entry!==null&&smartScalpDecision?.entry!==undefined?showMetric(smartScalpDecision.entry)+' / '+showMetric(smartScalpDecision.stop_loss):'--'}/>
  <Row label="Target 1 / Target 2" value={smartScalpDecision?.target_1!==null&&smartScalpDecision?.target_1!==undefined?showMetric(smartScalpDecision.target_1)+' / '+showMetric(smartScalpDecision.target_2):'--'}/>
  <Row label="Risk" value={riskScore===null?'--':riskScore+'/100 • '+riskLevel}/>
  <Row label="Decision explanation" value={(smartScalpDecision?.reasons||['Waiting for verified 1m entry and 3m trend inputs.']).join(' ')}/>
 </Card>
 <Card title="TECHNICAL + OPTION GREEKS">
  <Row label="EMA 20 / EMA 50" value={showMetric(analysisIndicators.ema20)+' / '+showMetric(analysisIndicators.ema50)}/>
  <Row label="RSI / MACD" value={showMetric(analysisIndicators.rsi14)+' / '+showMetric(analysisIndicators.macd,4)}/>
  <Row label="VWAP / Breakout" value={showMetric(analysisIndicators.vwap)+' / '+(aiReady?aiValue(aiAnalysis.breakout_status):'WAITING')}/>
  <Row label="IV / Delta" value={showMetric(scalpContract?.iv)+' / '+showMetric(scalpContract?.delta,4)}/>
  <Row label="Gamma / Theta / Vega" value={showMetric(scalpContract?.gamma,5)+' / '+showMetric(scalpContract?.theta,4)+' / '+showMetric(scalpContract?.vega,4)}/>
  <Row label="OI / OI change / Volume" value={scalpContract?optionFmt(scalpContract.oi)+' / '+optionFmt(scalpContract.oi_change)+' / '+optionFmt(scalpContract.volume):'--'}/>
  <Row label="Greeks availability" value={scalpGreeks?'Available from FYERS':'Missing • WAIT'}/>
  <AppText style={s.settingDesc}>No synthetic market values. If live data or required Greeks are missing, the AI decision remains WAIT.</AppText>
 </Card>
 <Card title="READ ONLY • SAFETY">
  <Row label="Order execution" value="DISABLED"/>
  <Row label="Data source" value="Existing FYERS feed only"/>
  <AppText style={s.settingDesc}>Targets are illustrative reference levels, not guaranteed fills or returns. This section does not place orders.</AppText>
 </Card>
 </>:page==='performance'?<>
 <Card title="AI PERFORMANCE CENTER" extra={<AppText style={s.green}>● DAILY REPORT</AppText>}>
  <AppText style={s.settingDesc}>Signal outcomes are checked against the next available verified candle close. This is measured historical direction accuracy, not a profit guarantee.</AppText>
  <View style={s.split}><TouchableOpacity onPress={()=>setPerformanceMonth(new Date(performanceMonth.getFullYear(),performanceMonth.getMonth()-1,1))} style={s.chip}><AppText style={s.chipText}>‹ PREV</AppText></TouchableOpacity><AppText style={[s.value,{fontSize:16}]}>{performanceMonth.toLocaleDateString('en-IN',{month:'long',year:'numeric'})}</AppText><TouchableOpacity onPress={()=>setPerformanceMonth(new Date(performanceMonth.getFullYear(),performanceMonth.getMonth()+1,1))} style={s.chip}><AppText style={s.chipText}>NEXT ›</AppText></TouchableOpacity></View>
  <View style={{flexDirection:'row',flexWrap:'wrap',marginTop:8}}>{['Su','Mo','Tu','We','Th','Fr','Sa'].map((d,i)=><View key={d+i} style={{width:'14.285%',alignItems:'center',paddingVertical:7}}><AppText style={s.settingDesc}>{d}</AppText></View>)}
  {Array.from({length:new Date(performanceMonth.getFullYear(),performanceMonth.getMonth(),1).getDay()},(_,i)=><View key={'blank'+i} style={{width:'14.285%',padding:3}}/>)}
  {Array.from({length:new Date(performanceMonth.getFullYear(),performanceMonth.getMonth()+1,0).getDate()},(_,i)=>i+1).map(day=>{const date=new Date(performanceMonth.getFullYear(),performanceMonth.getMonth(),day),key=perfDateKey(date),rows=performanceRecords.filter(x=>x.date===key&&x.status!=='PENDING'),wins=rows.filter(x=>x.status==='SUCCESS').length,loss=rows.filter(x=>x.status==='FAILED').length,rate=rows.length?Math.round(wins/rows.length*100):null,selected=performanceDate===key;return <TouchableOpacity key={key} onPress={()=>setPerformanceDate(key)} style={{width:'14.285%',padding:3}}><View style={{minHeight:43,borderRadius:8,alignItems:'center',justifyContent:'center',backgroundColor:selected?accent:rate===null?bg:rate>=50?'#176B43':'#78353B',borderWidth:1,borderColor:selected?accent:accent+'35'}}><AppText style={{fontSize:12,fontWeight:'900',color:selected?'#07111F':rate===null?fg:'#FFFFFF'}}>{day}</AppText><AppText style={{fontSize:8,color:selected?'#07111F':rate===null?muted:'#FFFFFF'}}>{rate===null?'':rate+'%'}</AppText></View></TouchableOpacity>})}</View>
  <AppText style={s.settingDesc}>Market session: 9:15 AM – 3:30 PM IST • Tap any date to view its saved report.</AppText>
 </Card>
 {(()=>{const dayRows=performanceRecords.filter(x=>x.date===performanceDate),done=dayRows.filter(x=>x.status!=='PENDING'),wins=done.filter(x=>x.status==='SUCCESS').length,loss=done.filter(x=>x.status==='FAILED').length,rate=done.length?Math.round(wins/done.length*100):null,tools=[...new Set(dayRows.map(x=>x.tool))];return <><Card title={'SELECTED DATE • '+perfFormatDate(performanceDate)}><Row label="Verified directional accuracy" value={rate===null?'--':rate+'%'}/><Row label="Total recorded signals" value={String(dayRows.length)}/><Row label="Successful / Failed" value={wins+' / '+loss}/><Row label="Pending" value={String(dayRows.filter(x=>x.status==='PENDING').length)}/><Row label="Market session" value="9:15 AM – 3:30 PM IST"/><AppText style={s.settingDesc}>{dayRows.length?'Only signals recorded on this device from the day selected are included.':'No saved signal data for this date. Earlier dates cannot be reconstructed if tracking was not active.'}</AppText></Card>
 <Card title="EIGHT SECTIONS • INDIVIDUAL INDICATOR ACCURACY">{[
 {section:'1. Market Sentiment',tools:['Market Sentiment']},
 {section:'2. Smart AI Decision',tools:['Smart AI Decision']},
 {section:'3. AI Analysis',tools:['AI Analysis']},
 {section:'4. Support & Resistance',tools:['Resistance Break','Support Break']},
 {section:'5. Technical Indicators',tools:['RSI','MACD','EMA 20 / 50','VWAP','Supertrend','Volume']},
 {section:'6. AI Market Analysis',tools:['Breakout / Breakdown','Bull Trap','Bear Trap','Next 5-minute Outlook']},
 {section:'7. Risk Meter',tools:['Risk Meter','Trend Stability','Momentum Intensity']},
 {section:'8. Smart Trade Decision',tools:['Smart Trade Decision']}
].map(group=><View key={group.section} style={{marginTop:7,marginBottom:8}}><AppText style={[s.settingTitle,{color:accent,marginBottom:3}]}>{group.section}</AppText>{group.tools.map(tool=>{const a=dayRows.filter(x=>x.tool===tool&&x.status!=='PENDING'),w=a.filter(x=>x.status==='SUCCESS').length,p=dayRows.filter(x=>x.tool===tool&&x.status==='PENDING').length,pct=a.length?Math.round(w/a.length*100):null;return <View key={tool} style={s.row}><AppText style={[s.rowLabel,{flex:1}]}>{tool}</AppText><AppText style={{fontSize:12,fontWeight:'900',color:pct===null?muted:pct>=60?'#28D17C':'#F05B62'}}>{pct===null?(p?'PENDING':'-- • PENDING'):pct+'% • '+w+'/'+a.length}</AppText></View>})}</View>)}</Card>
 <Card title="LEGACY SIGNALS • REFERENCE">{['Smart AI Trade Decision','AI Analysis'].map(tool=>{const a=dayRows.filter(x=>x.tool===tool&&x.status!=='PENDING'),w=a.filter(x=>x.status==='SUCCESS').length;return <Row key={tool} label={tool} value={a.length?(Math.round(w/a.length*100)+'% • '+w+'/'+a.length):'-- • PENDING'}/>})}<Row label="All recorded tools combined" value={rate===null?'--':rate+'%'}/><AppText style={s.settingDesc}>Green: accuracy 60% or higher • Red: below 60% • PENDING: no validated sample yet. Missing indicator calculations are not simulated.</AppText></Card>
 <Card title="SIGNAL HISTORY">{dayRows.length?[...dayRows].sort((a,b)=>String(a.time).localeCompare(String(b.time))).map(x=><Row key={x.id} label={x.time+' • '+x.index+' • '+x.tool+' '+x.direction} value={x.status==='SUCCESS'?'SUCCESS':x.status==='FAILED'?'FAILED':'PENDING'}/>):<AppText style={s.settingDesc}>No signals recorded for this date.</AppText>}</Card></>})()}
 </>:page==='watchlist'?<>
 <Card title="SCANDLE ENGINE • PURE TECHNICAL">
  <AppText style={s.settingDesc}>5m Trend Filter • 1m / 5m Entry • Existing verified snapshots only • Read-only.</AppText>
  <View style={s.wrap}>{['1','5'].map(x=><TouchableOpacity key={x} onPress={()=>setScandleEntryTimeframe(x)} style={[s.chip,{borderColor:scandleEntryTimeframe===x?accent:'#77847766',backgroundColor:scandleEntryTimeframe===x?accent+'20':'transparent'}]}><AppText style={[s.chipText,{color:scandleEntryTimeframe===x?accent:fg}]}>{x}m ENTRY{x===scandleEntryTimeframe?' ✓':''}</AppText></TouchableOpacity>)}</View>
  <Row label="5m trend" value={scandleDecision?.entry?.trend_5m||'PENDING'}/>
  <Row label="Trigger A • 9 EMA Pullback" value={scandleDecision?.entry?.triggers?.some(x=>x.startsWith('A_'))?'CONFIRMED':'WAIT'}/>
  <Row label="Trigger B • VWAP Bounce / Rejection" value={scandleDecision?.entry?.triggers?.some(x=>x.startsWith('B_'))?'CONFIRMED':'WAIT'}/>
  <Row label="Trigger C • Micro Breakout" value={scandleDecision?.entry?.triggers?.some(x=>x.startsWith('C_'))?'CONFIRMED':'WAIT'}/>
  <Row label="5m ATR (14)" value={scandleDecision?.entry?.atr14_5m==null?'DATA UNAVAILABLE':Number(scandleDecision.entry.atr14_5m).toFixed(2)}/>
  <Row label="Index SL points" value={scandleDecision?.risk?.stop_loss_points==null?'DATA UNAVAILABLE':String(scandleDecision.risk.stop_loss_points)}/>
  <Row label="Targets" value="+20 (70%) / +30 (30%)"/>
  <Row label="Trailing" value="+12 Cost-to-Cost • T1 then +15"/>
 </Card>

 <Card title="AI MARKET VERDICT">
  <Row label="Score / available points" value={scandleDecision?.market_verdict?.score_label||'PENDING'}/>
  <Row label="Verdict" value={scandleDecision?.market_verdict?.verdict||'PENDING'}/>
  {Object.entries(scandleDecision?.market_verdict?.components||{}).map(([key,value])=><Row key={key} label={key.replace(/_/g,' ').toUpperCase()} value={String(value)}/>)}
  <AppText style={s.settingDesc}>PCR + ATM unwinding and NIFTY 50 breadth are not scored until source data is verified.</AppText>
 </Card>

 <Card title="NEXT 5-MINUTE CANDLE PROBABILITY">
  <Row label="Green Probability" value={scandleDecision?.next_5m_probability?.green_probability==null?'DATA UNAVAILABLE':scandleDecision.next_5m_probability.green_probability+'%'}/>
  <Row label="Red Probability" value={scandleDecision?.next_5m_probability?.red_probability==null?'DATA UNAVAILABLE':scandleDecision.next_5m_probability.red_probability+'%'}/>
  <Row label="Status" value={scandleDecision?.next_5m_probability?.status||'PENDING'}/>
  <AppText style={s.settingDesc}>Last-15-second timing cannot be guaranteed by existing 60-second snapshots. No new feed or WebSocket was added.</AppText>
 </Card>
 <Card title="DATA SAFETY">
  <Row label="Live Data Integration" value="UNCHANGED"/>
  <Row label="WebSocket" value="UNCHANGED"/>
  <Row label="Option Chain / Authorization" value="UNCHANGED"/>
  <Row label="Smart Scalping" value="UNCHANGED"/>
  <Row label="Order execution" value="DISABLED • READ ONLY"/>
 </Card></>:page==='technical'?<><Card title="TECHNICAL ANALYSIS"><Row label="RSI (14)" value={showMetric(analysisIndicators.rsi14)}/><Row label="MACD" value={showMetric(analysisIndicators.macd,4)}/><Row label="MACD Signal" value={showMetric(analysisIndicators.macd_signal,4)}/><Row label="VWAP" value={showMetric(analysisIndicators.vwap)}/><Row label="EMA 20" value={showMetric(analysisIndicators.ema20)}/><Row label="EMA 50" value={showMetric(analysisIndicators.ema50)}/><Row label="Volume" value={showMetric(analysisIndicators.volume,0)}/><Row label="Supertrend" value={showMetric(analysisIndicators.supertrend)}/></Card></>:page==='support'?<><Card title="SUPPORT & RESISTANCE"><Row label={analysisResolution==="D"?"Daily Resistance":"Selected-timeframe Resistance"} value={showMetric(centralResistance)}/><Row label={analysisResolution==="D"?"Daily Support":"Selected-timeframe Support"} value={showMetric(centralSupport)}/><AppText style={s.settingDesc}>{analysisResolution==="D"?"Central Engine levels from the latest 20 verified daily candles for "+selectedIndex+".":"Select Daily timeframe in Charts to view daily support and resistance. Existing market-data requests remain unchanged."}</AppText></Card></>:page==='risk'?<><Card title="VGROW • RISK GAUGE"><RiskGauge fg={fg} muted={muted} score={centralRiskScore} status={aiReady?'live':'pending'} fontFamily={FONT_FAMILY_MAP[selectedFont]||'sans-serif'} fontScale={fontScale}/><View style={{height:1,backgroundColor:accent+'35',marginVertical:12}}/><Row label="Current market risk" value={centralRiskScore===null?'--':Math.round(centralRiskScore)+'/100'}/><Row label="Volatility risk" value={centralRiskScore===null?'--':aiRiskLevel(centralRiskScore)}/><Row label="Trend strength" value={trendStability===null?'--':trendStability+'/100'}/><Row label="Risk category" value={centralRiskScore===null||centralRiskScore===undefined?'PENDING':aiRiskLevel(centralRiskScore)}/></Card><Card title="RISK BREAKDOWN"><Row label="Price volatility risk" value={riskScore===null?'--':Math.round(riskScore)+'/100'}/><Row label="Trend stability score" value={trendStability===null?'--':trendStability+'/100'}/><Row label="Momentum intensity" value={momentumScore===null?'--':momentumScore+'/100'}/><AppText style={s.settingDesc}>Calculated from verified FYERS candles for {selectedIndex}. Trend stability uses EMA 20/50 spread; momentum uses RSI 14. Values remain pending when source data is unavailable.</AppText></Card><Card title="AI LIQUIDITY STRENGTH"><View style={{backgroundColor:card,borderWidth:1,borderColor:accent+'55',borderRadius:16,padding:12}}><View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}><View style={{width:142,height:92,alignItems:'center',justifyContent:'flex-end'}}><Svg width="142" height="88" viewBox="0 0 200 105"><Path d="M20 90 A80 80 0 0 1 180 90" stroke={muted+'55'} strokeWidth="18" fill="none"/><Path d="M20 90 A80 80 0 0 1 60 20" stroke="#20C779" strokeWidth="18" fill="none"/><Path d="M60 20 A80 80 0 0 1 140 20" stroke="#F4B942" strokeWidth="18" fill="none"/><Path d="M140 20 A80 80 0 0 1 180 90" stroke="#F05B62" strokeWidth="18" fill="none"/><Line x1="100" y1="90" x2={liquidityNeedleX} y2={liquidityNeedleY} stroke={fg} strokeWidth="5" strokeLinecap="round"/><Circle cx="100" cy="90" r="8" fill={fg}/></Svg></View><View style={{flex:1,paddingHorizontal:9}}><AppText style={{color:fg,fontSize:17,fontWeight:'900',lineHeight:22}}>AI LIQUIDITY STRENGTH: {liquidityStrength===null?'--':Math.round(liquidityStrength)+'%'}</AppText><AppText style={{color:muted,fontSize:12,marginTop:4}}>{centralLiquidity?.active_zones>0?'Institutional SL Pools Active':centralLiquidity?.status==='ready'?'Liquidity zones detected':'Liquidity data pending'}</AppText></View><View style={{borderWidth:1,borderColor:liquidityBadgeColor,backgroundColor:liquidityBadgeColor+'14',borderRadius:8,paddingVertical:7,paddingHorizontal:8,maxWidth:112}}><AppText style={{color:liquidityBadgeColor,fontSize:11,fontWeight:'900',textAlign:'center'}}>{centralLiquidity?.badge||'PENDING'}</AppText></View></View><View style={{height:1,backgroundColor:muted+'44',marginVertical:12}}/><AppText style={{color:fg,fontSize:12,lineHeight:20}}>Detected Zones: {centralLiquidity?.status==='ready'?centralLiquidity.active_zones:'--'} Active, {centralLiquidity?.status==='ready'?centralLiquidity.swept_zones:'--'} Swept  •  Market Sentiment: {centralLiquidity?.sentiment||'PENDING'}  •  Distance to Major Zone: {centralLiquidity?.distance_points===null||centralLiquidity?.distance_points===undefined?'--':Number(centralLiquidity.distance_points).toFixed(2)+' pts'}</AppText></View>{centralLiquidity?.strongest_zone?<View style={{marginTop:10}}><Row label="Strongest zone" value={centralLiquidity.strongest_zone.side+' • '+centralLiquidity.strongest_zone.price}/><Row label="Touch score" value={centralLiquidity.strongest_zone.touch_score+'/35'}/><Row label="Volume score" value={centralLiquidity.strongest_zone.volume_score+'/30'+(centralLiquidity.strongest_zone.volume_multiple===null?' • Unavailable':' • '+centralLiquidity.strongest_zone.volume_multiple+'x')}/><Row label="PDH / PDL score" value={centralLiquidity.strongest_zone.previous_day_score+'/25'+(centralLiquidity.strongest_zone.previous_day_available?'':' • Unavailable')}/><Row label="Round number score" value={centralLiquidity.strongest_zone.round_number_score+'/10'}/></View>:<AppText style={s.settingDesc}>Liquidity zones will appear when the Central Engine has enough verified candle data. Missing volume or previous-day data is not assumed.</AppText>}</Card></>:page==='options'?<>
 <View style={{flexDirection:'row',gap:8,marginBottom:12}}>
  {['chain','greeks','strikepulse'].map(tab=><TouchableOpacity key={tab} onPress={()=>setOptionSectionTab(tab)} style={{flex:1,paddingVertical:12,paddingHorizontal:5,borderRadius:9,borderWidth:1,borderColor:optionSectionTab===tab?accent:'#77847755',backgroundColor:optionSectionTab===tab?accent+'22':'transparent',alignItems:'center'}}><AppText style={{fontSize:10,fontWeight:'900',color:optionSectionTab===tab?accent:muted}}>{tab==='chain'?'OPTION CHAIN':tab==='greeks'?'OPTION GREEKS':'STRIKEPULSE'}</AppText></TouchableOpacity>)}
 </View>
 {optionSectionTab==='chain'?<>
 <Card title="AI OPTION CHAIN ANALYZER" extra={<AppText style={optionChainStatus==='live'?s.green:s.accent}>{optionChainStatus==='live'?'● FYERS LIVE':optionChainStatus==='error'?'● FEED ERROR':'● '+optionChainStatus.toUpperCase()}</AppText>}>
  <AppText style={s.settingDesc}>AI-powered options intelligence • Read-only • No order execution</AppText>
  <View style={[s.split,{marginTop:7}]}><AppText style={s.rowLabel}>SELECTED INDEX</AppText><AppText style={s.accent}>{selectedIndex}</AppText></View>
  <View style={s.split}><AppText style={s.rowLabel}>SPOT PRICE</AppText><AppText style={s.value}>{optionFmt(optionSpot,2)}</AppText></View>
  <View style={s.split}><AppText style={s.rowLabel}>NEAREST EXPIRY</AppText><AppText style={s.value}>{optionExpiry}</AppText></View>
  <View style={s.split}><AppText style={s.rowLabel}>ATM STRIKE</AppText><AppText style={s.value}>{optionFmt(optionAtm)}</AppText></View>
  <Row label="PCR (OI)" value={optionFmt(optionSummary.pcr,3)}/>
  <Row label="MAX PAIN" value={optionFmt(optionSummary.max_pain)}/>
 </Card>
 <TouchableOpacity onPress={()=>setOptionAdvancedExpanded(value=>!value)} style={{padding:12,marginBottom:10,borderRadius:10,borderWidth:1,borderColor:accent+'55',backgroundColor:card,flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}><AppText style={{color:fg,fontSize:12,fontWeight:'900'}}>AI OPTION SCANNER & MARKET VERDICT</AppText><AppText style={{color:accent,fontSize:12,fontWeight:'900'}}>{optionAdvancedExpanded?'HIDE ▲':'SHOW ▼'}</AppText></TouchableOpacity>
  {optionAdvancedExpanded?<>
  <Card title="AI STRIKE • GREEK PROFIT SCANNER" extra={<AppText style={optionChainStatus==='live'?s.green:s.accent}>{aiStrikeReady?'● CALCULATED':'● '+optionChainStatus.toUpperCase()}</AppText>}>
  <AppText style={s.settingDesc}>25-point index move estimate • Existing Option Chain snapshot • READ ONLY</AppText>
  <View style={[s.split,{marginTop:10}]}>
   <View style={{flex:1,backgroundColor:'#20C77918',borderRadius:9,padding:10,marginRight:5}}>
    <AppText style={{color:'#20C779',fontWeight:'900',fontSize:12}}>CE BEST PICK</AppText>
    <AppText style={[s.value,{color:'#20C779',marginTop:5}]}>{aiStrikeCE?optionFmt(aiStrikeCE.row.strike_price)+' CE':'DATA UNAVAILABLE'}</AppText>
    <AppText style={s.chartCaption}>LTP ₹{aiStrikeCE?optionFmt(aiStrikeCE.row.ltp,2):'--'} • Score {aiStrikeCE?aiStrikeCE.score+'/100':'--'}</AppText>
    <AppText style={s.chartCaption}>Est. {aiStrikeCE?(aiStrikeCE.gain>=0?'+':'')+optionFmt(aiStrikeCE.gain,2)+' pts':'--'} • ROI {aiStrikeCE?optionFmt(aiStrikeCE.roi,1)+'%':'--'}</AppText>
   </View>
   <View style={{flex:1,backgroundColor:'#F06B7218',borderRadius:9,padding:10,marginLeft:5}}>
    <AppText style={{color:'#F06B72',fontWeight:'900',fontSize:12}}>PE BEST PICK</AppText>
    <AppText style={[s.value,{color:'#F06B72',marginTop:5}]}>{aiStrikePE?optionFmt(aiStrikePE.row.strike_price)+' PE':'DATA UNAVAILABLE'}</AppText>
    <AppText style={s.chartCaption}>LTP ₹{aiStrikePE?optionFmt(aiStrikePE.row.ltp,2):'--'} • Score {aiStrikePE?aiStrikePE.score+'/100':'--'}</AppText>
    <AppText style={s.chartCaption}>Est. {aiStrikePE?(aiStrikePE.gain>=0?'+':'')+optionFmt(aiStrikePE.gain,2)+' pts':'--'} • ROI {aiStrikePE?optionFmt(aiStrikePE.roi,1)+'%':'--'}</AppText>
   </View>
  </View>
  <AppText style={[s.settingTitle,{marginTop:12}]}>GREEK PROFIT MATRIX</AppText>
  {['CE','PE'].map(type=>{const picks=aiStrikeCandidates(type).slice(0,4);return <View key={type} style={{marginTop:7}}>
   <AppText style={{color:type==='CE'?'#20C779':'#F06B72',fontWeight:'900',fontSize:11,marginBottom:5}}>{type} STRIKES</AppText>
   {picks.length?picks.map(p=><View key={type+'-'+p.row.strike_price} style={[s.split,{paddingVertical:7,borderBottomWidth:1,borderColor:'#77847725'}]}>
    <View style={{flex:1}}><AppText style={s.rowLabel}>{optionFmt(p.row.strike_price)} • LTP ₹{optionFmt(p.row.ltp,2)}</AppText><AppText style={s.chartCaption}>Δ {optionFmt(p.row.delta,3)} • Γ {optionFmt(p.row.gamma,5)} • Θ/hr {optionFmt(p.row.theta,2)}</AppText></View>
    <View style={{alignItems:'flex-end'}}><AppText style={{color:accent,fontWeight:'900'}}>{p.score}/100</AppText><AppText style={s.chartCaption}>{p.gain>=0?'+':''}{optionFmt(p.gain,2)} pts • {optionFmt(p.roi,1)}%</AppText></View>
   </View>):<AppText style={s.settingDesc}>Greek values unavailable for {type} contracts.</AppText>}
  </View>})}
  <AppText style={[s.settingDesc,{marginTop:9}]}>Estimate assumes a favourable 25-point move and 5-minute holding; Theta is treated as points/hour. Vega impact is excluded until IV-change input is available. Score is a relative ranking, not guaranteed profit probability.</AppText>
  <Row label="Gamma / Theta / IV alerts" value="PENDING • trigger validation required"/>
 </Card>
 <Card title="AI MARKET VERDICT" extra={<AppText style={centralMarketVerdict?.status==='ready'?s.green:centralMarketVerdict?.status==='partial'?s.accent:s.accent}>{centralMarketVerdict?.status==='ready'?'● CENTRAL ENGINE':centralMarketVerdict?.status==='partial'?'● PARTIAL DATA':'● DATA PENDING'}</AppText>}>
  <View style={{backgroundColor:card,borderRadius:16,borderWidth:1,borderColor:verdictColor+'66',padding:14,marginTop:4}}>
   <View style={{alignItems:'center'}}>
    <AppText style={{fontSize:11,fontWeight:'900',letterSpacing:1.5,color:muted}}>INSTITUTIONAL MARKET BIAS</AppText>
    <AppText style={{fontSize:24,fontWeight:'900',color:verdictColor,textAlign:'center',marginTop:7}}>{centralMarketVerdict?.verdict||'DATA PENDING'}</AppText>
    <AppText style={{fontSize:12,fontWeight:'900',color:verdictColor,marginTop:5}}>VERDICT SCORE: {verdictScore===null||verdictScore===undefined?'--':verdictScore+'/100'} • {centralMarketVerdict?.conviction||'WAITING FOR DATA'}</AppText>
   </View>
   <View style={{flexDirection:'row',height:13,borderRadius:9,overflow:'hidden',marginTop:16,backgroundColor:'#F06B72'}}><View style={{width:(verdictScore===null||verdictScore===undefined?0:verdictScore)+'%',backgroundColor:'#20C779'}}/></View>
   <View style={{flexDirection:'row',justifyContent:'space-between',marginTop:7}}><AppText style={{fontSize:12,color:'#20C779',fontWeight:'900'}}>{centralMarketVerdict?.bulls_pct==null?'--':centralMarketVerdict.bulls_pct+'%'} BULLS</AppText><AppText style={{fontSize:12,color:'#F06B72',fontWeight:'900'}}>{centralMarketVerdict?.bears_pct==null?'--':centralMarketVerdict.bears_pct+'%'} BEARS</AppText></View>
   <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginTop:15}}><AppText style={{fontSize:12,color:muted,fontWeight:'800'}}>AI CONFIDENCE</AppText><AppText style={{fontSize:19,color:fg,fontWeight:'900'}}>{centralMarketVerdict?.confidence==null?'--':centralMarketVerdict.confidence+'%'}</AppText></View>
   <AppText style={{fontSize:10,color:muted,marginTop:2}}>{centralMarketVerdict?.confidence==null?'Signal agreement pending':'Signal agreement • not a profit probability'}</AppText>
  </View>
  <View style={{marginTop:13}}>
   {[verdictPill('INTRADAY OI FLOW',verdictPillars.oi_flow),verdictPill('PRICE vs VWAP',verdictPillars.vwap),verdictPill('5m / 15m ALIGNMENT',verdictPillars.mtf),verdictPill('TRAP & VOLATILITY',verdictPillars.trap)].map(pill=><View key={pill.label} style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:10,paddingHorizontal:11,marginBottom:7,borderRadius:10,backgroundColor:card,borderWidth:1,borderColor:pill.color+'55'}}><View style={{flex:1}}><AppText style={{fontSize:11,color:muted,fontWeight:'800'}}>{pill.label}</AppText><AppText style={{fontSize:12,color:pill.color,fontWeight:'900',marginTop:3}}>{pill.labelText}</AppText></View><AppText style={{fontSize:15,color:fg,fontWeight:'900'}}>{pill.score==null?'--':Number(pill.score).toFixed(1)+'/25'}</AppText></View>)}
  </View>
  <View style={{marginTop:7,padding:13,borderRadius:12,backgroundColor:centralMarketVerdict?.action_bias?.startsWith('🚨')?'#F06B7220':'#D9A62A20',borderWidth:1,borderColor:centralMarketVerdict?.action_bias?.startsWith('🚨')?'#F06B72':'#D9A62A'}}><AppText style={{fontSize:12,color:fg,fontWeight:'900',lineHeight:19}}>{centralMarketVerdict?.action_bias||'⏸️ ACTION BIAS: WAITING FOR VERIFIED CENTRAL ENGINE DATA'}</AppText></View>
  <AppText style={[s.settingDesc,{marginTop:10}]}>Source: existing Central Engine candles, indicators, option-chain snapshot, Breakout Radar and Risk Gauge. {centralDecisionError||centralMarketVerdict?.note||centralBreakoutRadar?.reason||'Missing inputs remain PENDING.'} Read-only; no orders are placed.</AppText>
 </Card></>:null}
  </>:null}
 <Card title={optionSectionTab==='chain'?'OPTION CHAIN':optionSectionTab==='greeks'?'LIVE OPTION GREEKS':'STRIKEPULSE'} extra={<AppText style={optionStreamStatus==='live'?s.green:s.accent}>{optionStreamStatus==='live'?'LIVE TICKS':optionChainStatus==='live'?'SNAPSHOT • '+optionStreamStatus.toUpperCase():optionStreamStatus.toUpperCase()}</AppText>}>
   {optionSectionTab==='strikepulse'?<>
    <View style={{paddingVertical:5,marginBottom:10}}>
     <View style={{flexDirection:'row',alignItems:'center',gap:9}}>
      <AppText style={{fontSize:25,color:accent,fontWeight:'900'}}>〽</AppText>
      <View style={{flex:1}}><AppText style={{fontSize:19,color:fg,fontWeight:'900',letterSpacing:0.5}}>StrikePulse</AppText><AppText style={{fontSize:10,color:muted,fontWeight:'800',letterSpacing:1}}>SMART GREEKS & PROFIT PROBABILITY</AppText></View>
     </View>
     <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginTop:13,padding:11,borderRadius:11,backgroundColor:card,borderWidth:1,borderColor:accent+'44'}}>
      <View style={{flex:1}}><AppText style={{fontSize:13,color:fg,fontWeight:'900'}}>{optionQuoteName} • {optionFmt(optionSpot,2)}</AppText><AppText style={{fontSize:11,color:Number(marketQuotes?.[optionQuoteName]?.change)>=0?'#20C779':'#F06B72',fontWeight:'800'}}>{marketQuotes?.[optionQuoteName]?.change==null?'--':(Number(marketQuotes[optionQuoteName].change)>=0?'+':'')+optionFmt(marketQuotes[optionQuoteName].change,2)} ({marketQuotes?.[optionQuoteName]?.change_percent==null?'--':(Number(marketQuotes[optionQuoteName].change_percent)>=0?'+':'')+optionFmt(marketQuotes[optionQuoteName].change_percent,2)+'%'})</AppText></View>
      <View style={{paddingHorizontal:10,paddingVertical:7,borderRadius:18,backgroundColor:accent+'18',borderWidth:1,borderColor:accent+'66',alignItems:'flex-end'}}><AppText style={{fontSize:9,color:muted,fontWeight:'800'}}>EXPIRY</AppText><AppText style={{fontSize:11,color:accent,fontWeight:'900'}}>{optionExpiry}</AppText></View>
     </View>
    </View>
    <View style={{flexDirection:'row',gap:7,marginBottom:9}}>
     {[1,2].map(n=><TouchableOpacity key={n} onPress={()=>setStrikePulseLots(n)} style={{flex:1,paddingVertical:11,borderRadius:9,borderWidth:1,borderColor:strikePulseLots===n?accent:'#77847755',backgroundColor:strikePulseLots===n?accent+'22':'transparent',alignItems:'center'}}><AppText style={{color:strikePulseLots===n?accent:muted,fontWeight:'900'}}>{n} Lot{n===2?'s':''} ({strikePulseResult.lotSize?strikePulseResult.lotSize*n:'--'} Qty)</AppText></TouchableOpacity>)}
    </View>
    <View style={{flexDirection:'row',gap:7,marginBottom:10}}>
     {['CE','PE'].map(side=><TouchableOpacity key={side} onPress={()=>{setStrikePulseSide(side);setStrikePulseSelected(null);}} style={{flex:1,paddingVertical:10,borderRadius:9,borderWidth:1,borderColor:strikePulseSide===side?(side==='CE'?'#20C779':'#F06B72'):'#77847755',backgroundColor:strikePulseSide===side?(side==='CE'?'#20C77920':'#F06B7220'):'transparent',alignItems:'center'}}><AppText style={{fontSize:12,fontWeight:'900',color:strikePulseSide===side?(side==='CE'?'#20C779':'#F06B72'):muted}}>{side} • {side==='CE'?'CALL OPTIONS':'PUT OPTIONS'}</AppText></TouchableOpacity>)}
    </View>
    <View style={{padding:10,borderRadius:9,backgroundColor:accent+'12',borderWidth:1,borderColor:accent+'33',marginBottom:9}}><AppText style={{fontSize:10,color:accent,fontWeight:'900',textAlign:'center'}}>BASED ON +{Math.abs(Number(strikePulseMove)||100)} PTS EXPECTED TARGET MOVE  |  {strikePulseHours||3} HRS</AppText></View>
    <View style={{flexDirection:'row',gap:7,marginBottom:9}}>
     <View style={{flex:1}}><AppText style={s.chartCaption}>TARGET MOVE (PTS)</AppText><TextInput value={strikePulseMove} onChangeText={setStrikePulseMove} keyboardType="decimal-pad" placeholder="100" placeholderTextColor={muted} style={{color:fg,borderWidth:1,borderColor:accent+'55',borderRadius:8,padding:8,marginTop:4}}/></View>
     <View style={{flex:1}}><AppText style={s.chartCaption}>TARGET TIME (HRS)</AppText><TextInput value={strikePulseHours} onChangeText={setStrikePulseHours} keyboardType="decimal-pad" placeholder="3" placeholderTextColor={muted} style={{color:fg,borderWidth:1,borderColor:accent+'55',borderRadius:8,padding:8,marginTop:4}}/></View>
     <View style={{flex:1}}><AppText style={s.chartCaption}>IV CHANGE</AppText><TextInput value={strikePulseDeltaIV} onChangeText={setStrikePulseDeltaIV} keyboardType="decimal-pad" placeholder="0" placeholderTextColor={muted} style={{color:fg,borderWidth:1,borderColor:accent+'55',borderRadius:8,padding:8,marginTop:4}}/></View>
    </View>
    <Row label="Spot / ATM" value={optionSpot&&optionAtm?optionFmt(optionSpot,2)+' / '+optionFmt(optionAtm):'PENDING'}/><Row label="Lot size" value={strikePulseResult.lotSize?String(strikePulseResult.lotSize)+' units':'UNAVAILABLE'}/>
    {strikePulseResult.rows.length?strikePulseResult.rows.filter(item=>item.type===strikePulseSide).map(item=><TouchableOpacity activeOpacity={0.9} key={'sp-'+item.type+'-'+item.strike} onPress={()=>setStrikePulseSelected(item.type+'-'+item.strike)} style={{padding:12,marginTop:9,borderRadius:12,borderWidth:item.pick?2:1,borderColor:item.pick?'#20C779':strikePulseSelected===item.type+'-'+item.strike?accent:'#77847744',backgroundColor:item.pick?'#20C77912':card}}>
     <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
      <View><AppText style={{fontSize:13,fontWeight:'900',color:item.type==='CE'?'#20C779':'#F06B72'}}>{item.kind} • {optionFmt(item.strike)}</AppText><AppText style={s.chartCaption}>{item.greeks?.source==='ESTIMATED'?'EST. GREEKS':'FYERS GREEKS'}</AppText></View>
      <View style={{alignItems:'flex-end'}}><View style={{paddingHorizontal:9,paddingVertical:5,borderRadius:14,backgroundColor:accent+'18',borderWidth:1,borderColor:accent+'55'}}><AppText style={{fontSize:10,color:accent,fontWeight:'900'}}>SCORE {item.score??'--'}</AppText></View>{item.pick?<AppText style={{fontSize:10,color:'#20C779',fontWeight:'900',marginTop:5}}>⚡ STRIKEPULSE PICK • {item.score}/100</AppText>:null}</View>
     </View>
     {item.ready?<>
      <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginTop:12}}>
       <View style={{flex:1}}><AppText style={s.chartCaption}>NET PROFIT • AFTER EST. CHARGES</AppText><AppText style={{fontSize:19,fontWeight:'900',color:item.financialReady?(item.netProfit>=0?'#20C779':'#F06B72'):muted}}>{item.financialReady?(item.netProfit>=0?'+':'')+'₹'+optionFmt(item.netProfit,0):'LOT SIZE UNAVAILABLE'}</AppText><AppText style={{fontSize:11,color:muted,fontWeight:'800'}}>{item.financialReady?(item.roi>=0?'+':'')+optionFmt(item.roi,1)+'% ROI':'Capital / ROI pending verified lot size'}</AppText></View>
       <View style={{width:76,height:76,borderRadius:38,borderWidth:6,borderColor:item.pop>=60?'#20C779':item.pop>=45?'#D9A62A':'#F06B72',alignItems:'center',justifyContent:'center',backgroundColor:card}}><AppText style={{fontSize:17,fontWeight:'900',color:fg}}>{optionFmt(item.pop,0)}%</AppText><AppText style={{fontSize:8,color:muted,fontWeight:'900'}}>PROFIT PROB.</AppText></View>
      </View>
      <View style={{height:1,backgroundColor:'#77847755',marginVertical:10}}/>
      <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'}}>{[['LTP',item.premium],['Target Prem.',item.targetPremium],['Capital',item.capital],['Breakeven',item.breakeven]].map(([label,value])=><View key={label} style={{width:'48%',paddingVertical:4}}><AppText style={s.chartCaption}>{label}</AppText><AppText style={{fontSize:12,fontWeight:'800',color:fg}}>{'₹'+optionFmt(value,2)}</AppText></View>)}</View>
      <View style={{height:1,backgroundColor:'#77847755',marginVertical:8}}/>
      <AppText style={{fontSize:10,color:muted,fontWeight:'800'}}>{item.greeks.source==='ESTIMATED'?'Est. Greeks':'FYERS Greeks'}: Δ {optionFmt(item.greeks.delta,2)}  |  Γ {optionFmt(item.greeks.gamma,4)}  |  Θ {optionFmt(item.greeks.theta,1)}  |  Vega {optionFmt(item.greeks.vega,2)}  |  IV {optionFmt(item.greeks.iv,1)}%</AppText>
     </>:<AppText style={[s.settingDesc,{marginTop:8}]}>{item.reason||'Required market data unavailable; no score or POP generated.'}</AppText>}
    </TouchableOpacity>):<AppText style={[s.settingDesc,{marginTop:10}]}>Waiting for verified {strikePulseSide} contract data.</AppText>}
    {strikePulseResult.rows.length?(()=>{const list=strikePulseResult.rows.filter(item=>item.type===strikePulseSide&&item.ready);const selected=list.find(item=>item.type+'-'+item.strike===strikePulseSelected)||list.find(item=>item.pick)||list.find(item=>item.kind==='ATM')||list[0];return selected?<View style={{marginTop:12,padding:12,borderRadius:12,borderWidth:1,borderColor:accent+'66',backgroundColor:card}}><AppText style={{fontSize:10,color:muted,fontWeight:'900'}}>SELECTED: {optionFmt(selected.strike)} {selected.type} ({selected.kind}) • {strikePulseLots} LOT{strikePulseLots===2?'S':''}</AppText><AppText style={{fontSize:12,color:fg,fontWeight:'900',marginTop:5}}>TOTAL CAPITAL  ₹{optionFmt(selected.capital,0)}</AppText>{selected.financialReady?<TouchableOpacity onPress={()=>Alert.alert('Read-only mode','Quick Buy is display-only. Vgrow does not place or execute orders.')} style={{marginTop:10,paddingVertical:13,borderRadius:10,backgroundColor:accent,alignItems:'center'}}><AppText style={{fontSize:12,color:'#06120B',fontWeight:'900'}}>QUICK BUY {selected.type==='CE'?'CALL':'PUT'} OPTION • ₹{optionFmt(selected.capital,0)}</AppText><AppText style={{fontSize:9,color:'#06120B',fontWeight:'800',marginTop:2}}>DISPLAY ONLY • NO ORDER EXECUTION</AppText></TouchableOpacity>:<AppText style={[s.settingDesc,{marginTop:8}]}>Quick Buy amount unavailable until verified lot size is received.</AppText>}</View>:null;})():null}
    <AppText style={[s.settingDesc,{marginTop:10}]}>POP is a Black-Scholes risk-neutral expiry estimate, not a guaranteed win rate. Estimated Greeks are labelled; unavailable inputs are never fabricated. Charges are estimated at ₹60 per lot.</AppText>
   </>:optionSectionTab==='chain'?<>
    <View style={{flexDirection:'row',justifyContent:'space-between',marginBottom:8}}><AppText style={[s.chartCaption,{color:'#20C779',fontWeight:'900'}]}>CALLS (CE)</AppText><AppText style={[s.chartCaption,{color:accent,fontWeight:'900'}]}>STRIKE</AppText><AppText style={[s.chartCaption,{color:'#F06B72',fontWeight:'900'}]}>PUTS (PE)</AppText></View>
    {optionNearby.length?optionNearby.map(strike=>{const ce=optionRowByContract.get(Number(strike)+'|CE');const pe=optionRowByContract.get(Number(strike)+'|PE');const atm=strike===optionAtm;return <View key={strike} style={[s.split,{paddingVertical:5,borderBottomWidth:atm?2:1,borderTopWidth:atm?2:0,borderColor:atm?(optionStreamStatus==='live'?'#20C779':accent):'#77847725',backgroundColor:atm?(optionStreamStatus==='live'?'#20C77920':accent+'24'):'transparent'}]}><View style={{flex:1}}><AppText style={{color:'#20C779',fontSize:12,fontWeight:'800'}}>{optionFmt(ce?.ltp,2)}</AppText><AppText style={s.chartCaption}>OI {optionFmt(ce?.oi)} • Δ {optionFmt(ce?.oi_change)}</AppText></View><View style={{flex:1,alignItems:'center'}}><View style={{paddingHorizontal:7,paddingVertical:3,borderRadius:7,borderWidth:atm?1:0,borderColor:optionStreamStatus==='live'?'#20C779':accent,backgroundColor:atm?(optionStreamStatus==='live'?'#20C77925':accent+'20'):'transparent'}}><AppText style={[s.value,{fontSize:12,color:atm&&optionStreamStatus==='live'?'#20C779':atm?accent:fg}]}>{optionFmt(strike)}</AppText></View>{atm?<AppText style={{fontSize:8,color:optionStreamStatus==='live'?'#20C779':accent,fontWeight:'900'}}>ATM</AppText>:null}</View><View style={{flex:1,alignItems:'flex-end'}}><AppText style={{color:'#F06B72',fontSize:12,fontWeight:'800'}}>{optionFmt(pe?.ltp,2)}</AppText><AppText style={s.chartCaption}>OI {optionFmt(pe?.oi)} • Δ {optionFmt(pe?.oi_change)}</AppText></View></View>}):<AppText style={s.settingDesc}>{optionChainStatus==='error'?'FYERS option chain unavailable. Check authorization/API access.':'Waiting for verified option-chain data.'}</AppText>}
    <Row label="Call OI" value={optionFmt(optionSummary.call_oi)}/><Row label="Put OI" value={optionFmt(optionSummary.put_oi)}/><Row label="Call volume" value={optionFmt(optionSummary.total_call_volume)}/><Row label="Put volume" value={optionFmt(optionSummary.total_put_volume)}/>
    <AppText style={s.settingDesc}>LTP updates on verified FYERS option ticks. OI / OI change refresh from existing FYERS snapshots or ticks. Refresh timing is unchanged.</AppText>
   </>:<>
    <AppText style={s.settingDesc}>CE / PE Greeks for every available strike. FYERS values are preferred; missing Greeks are estimated from that contract's IV, live spot and expiry when those inputs are available.</AppText>
    <View style={{flexDirection:'row',justifyContent:'space-between',paddingVertical:8,borderBottomWidth:1,borderColor:'#77847755'}}><AppText style={[s.chartCaption,{color:accent,fontWeight:'900'}]}>STRIKE</AppText><AppText style={[s.chartCaption,{color:'#20C779',fontWeight:'900'}]}>CALL (CE)</AppText><AppText style={[s.chartCaption,{color:'#F06B72',fontWeight:'900'}]}>PUT (PE)</AppText></View>
    {optionNearbyAll.length?optionNearbyAll.map(strike=>{const ceItem=optionGreeksByContract.get(Number(strike)+'|CE');const peItem=optionGreeksByContract.get(Number(strike)+'|PE');const ce=ceItem?.greeks||{};const pe=peItem?.greeks||{};const f=(v,d)=>v===null||v===undefined||v===''||!Number.isFinite(Number(v))?'--':Number(v).toFixed(d);return <View key={'greeks-'+strike} style={{paddingVertical:9,borderBottomWidth:1,borderColor:'#77847725',backgroundColor:Number(strike)===Number(optionAtm)?accent+'12':'transparent'}}>
     <AppText style={{fontSize:12,fontWeight:'900',color:Number(strike)===Number(optionAtm)?accent:fg,marginBottom:7}}>{optionFmt(strike)} {Number(strike)===Number(optionAtm)?'• ATM':''}</AppText>
     <View style={{flexDirection:'row',gap:8}}>
      <View style={{flex:1}}><AppText style={{fontSize:10,color:'#20C779',fontWeight:'900',marginBottom:4}}>CE • {ce.source||'PENDING'}</AppText><AppText style={s.chartCaption}>Δ {f(ce?.delta,4)}  Γ {f(ce?.gamma,5)}</AppText><AppText style={s.chartCaption}>Θ {f(ce?.theta,4)}  Vega {f(ce?.vega,4)}</AppText><AppText style={s.chartCaption}>IV {f(ce?.iv??ce?.implied_volatility,2)}%</AppText></View>
      <View style={{flex:1}}><AppText style={{fontSize:10,color:'#F06B72',fontWeight:'900',marginBottom:4}}>PE • {pe.source||'PENDING'}</AppText><AppText style={s.chartCaption}>Δ {f(pe?.delta,4)}  Γ {f(pe?.gamma,5)}</AppText><AppText style={s.chartCaption}>Θ {f(pe?.theta,4)}  Vega {f(pe?.vega,4)}</AppText><AppText style={s.chartCaption}>IV {f(pe?.iv??pe?.implied_volatility,2)}%</AppText></View>
     </View>
    </View>}):<AppText style={s.settingDesc}>Waiting for FYERS option-chain Greeks.</AppText>}
    <AppText style={[s.settingDesc,{marginTop:9}]}>FYERS Greeks are shown as FYERS; estimated or mixed values are labelled per contract. A missing value stays -- when IV, expiry or spot is insufficient. Existing snapshot and stream schedules are unchanged.</AppText>
   </>}
  </Card>







 </>:<>
 <Card title="PERSONALIZATION"><AppText style={s.eyebrow}>{t.theme} • 20 THEMES</AppText><View style={s.wrap}>{THEMES.map((x,i)=><TouchableOpacity key={x[0]} onPress={()=>setTheme(i)} style={[s.chip,{backgroundColor:x[1],borderColor:theme===i?x[3]:'#77847766'}]}><AppText style={[s.chipText,{color:THEMES[i][4]}]}>{x[0]}{theme===i?' ✓':''}</AppText></TouchableOpacity>)}</View><View style={{height:1,backgroundColor:'#77847733',marginVertical:9}}/><AppText style={s.eyebrow}>{t.language} • 6 LANGUAGES</AppText><View style={s.wrap}>{LANGS.map((x,i)=><TouchableOpacity key={x} onPress={()=>setLang(i)} style={[s.chip,{borderColor:lang===i?accent:'#77847766'}]}><AppText style={[s.chipText,{color:fg}]}>{x}{lang===i?' ✓':''}</AppText></TouchableOpacity>)}</View></Card>
 <Card title="FONT & DISPLAY"><AppText style={s.eyebrow}>APP FONT • 29 OPTIONS</AppText><View style={s.wrap}>{FONT_OPTIONS.map(name=><TouchableOpacity key={name} onPress={()=>setSelectedFont(name)} style={[s.chip,{borderColor:selectedFont===name?accent:'#77847766',backgroundColor:selectedFont===name?accent+'20':'transparent'}]}><AppText style={[s.chipText,{color:fg}]}>{name}{selectedFont===name?' ✓':''}</AppText></TouchableOpacity>)}</View><View style={{height:1,backgroundColor:'#77847733',marginVertical:10}}/><View style={s.split}><AppText style={s.settingTitle}>FONT SIZE</AppText><AppText style={s.accent}>{Math.round(fontScale*100)}%</AppText></View><View style={{flexDirection:'row',alignItems:'center',marginTop:10}}><TouchableOpacity onPress={()=>setFontScale(v=>Math.max(.8,Math.round((v-.05)*100)/100))} style={[s.chip,{borderColor:accent}]}><AppText style={[s.chipText,{color:fg}]}>A−</AppText></TouchableOpacity><View style={{flex:1,height:7,backgroundColor:'#77847744',borderRadius:8,overflow:'hidden'}}><View style={{height:7,width:((fontScale-.8)/.6*100)+'%',backgroundColor:accent,borderRadius:8}}/></View><TouchableOpacity onPress={()=>setFontScale(v=>Math.min(1.4,Math.round((v+.05)*100)/100))} style={[s.chip,{borderColor:accent,marginLeft:8}]}><AppText style={[s.chipText,{color:fg}]}>A+</AppText></TouchableOpacity></View><AppText style={s.settingDesc}>Font size: 80% – 140%</AppText></Card>
 <Card title="INDEX LIVE SUBSCRIPTION CONTROL"><AppText style={s.settingDesc}>NIFTY 50 कायम ON राहील. इतर indices चे FYERS WebSocket live subscriptions गरजेनुसार बंद/पुन्हा सुरू करा. OFF केल्यावर त्या index चे नवीन live ticks थांबतील; ON केल्यावर पुन्हा सुरू होतील.</AppText>{[["BANKNIFTY","BANK NIFTY"],["FINNIFTY","FINNIFTY"],["SENSEX","SENSEX"]].map(([index,label])=><View key={index} style={s.setting}><View style={{flex:1,paddingRight:12}}><AppText style={s.settingTitle}>{label}</AppText><AppText style={s.settingDesc}>{indexSubscriptionEnabled[index]===false?"SUBSCRIPTION PAUSED":"LIVE SUBSCRIPTION ON"}</AppText></View><Switch value={indexSubscriptionReady&&indexSubscriptionEnabled[index]!==false} onValueChange={value=>toggleIndexSubscription(index,value)} disabled={!indexSubscriptionReady} trackColor={{true:accent}}/></View>)}<View style={[s.setting,{borderTopWidth:1,borderTopColor:accent+"33",paddingTop:10}]}><View style={{flex:1}}><AppText style={s.settingTitle}>NIFTY 50</AppText><AppText style={s.settingDesc}>ALWAYS ON • LOCKED</AppText></View><Switch value={true} disabled trackColor={{true:accent}}/></View></Card>
 <Card title="INDEX CALCULATION CONTROL"><AppText style={s.settingDesc}>प्रत्येक इंडेक्सचे AI calculations स्वतंत्रपणे ON/OFF करा. OFF केल्यावर AI निर्णय, Next Candle Probability, alerts आणि performance calculations थांबतील. Live data आणि WebSocket subscription सुरूच राहतील.</AppText>{['NIFTY','BANKNIFTY','FINNIFTY','SENSEX'].map(index=><View key={index} style={s.setting}><View style={{flex:1,paddingRight:12}}><AppText style={s.settingTitle}>{index}</AppText><AppText style={s.settingDesc}>{indexCalculationEnabled[index]===false?'AI calculations paused':'AI calculations enabled'}</AppText></View><Switch value={indexCalculationReady&&indexCalculationEnabled[index]!==false} onValueChange={value=>toggleIndexCalculation(index,value)} disabled={!indexCalculationReady} trackColor={{true:accent}}/></View>)}</Card>
 <Card title="SECURITY & ALERTS"><View style={s.setting}><View style={{flex:1,paddingRight:12}}><AppText style={s.settingTitle}>{t.notify}</AppText><AppText style={s.settingDesc}>Enable or disable Vgrow market notifications.</AppText></View><Switch value={notify} onValueChange={toggleNotifications} trackColor={{true:accent}}/></View>{notify&&<View style={[s.box,{padding:12,marginTop:8}]}><AppText style={s.settingTitle}>MARKET NOTIFICATION TYPES</AppText>{NOTIFICATION_TYPES.map(([key,label,desc])=><View key={key} style={[s.setting,{paddingVertical:8}]}><View style={{flex:1,paddingRight:8}}><AppText style={s.settingTitle}>{label}</AppText><AppText style={s.settingDesc}>{desc}</AppText></View><Switch value={!!notifyPrefs[key]} onValueChange={v=>updateNotifyPref(key,v)} trackColor={{true:accent}}/><TouchableOpacity onPress={()=>previewNotification(key,label)} style={[s.chip,{borderColor:accent,marginLeft:7,paddingVertical:6}]}><AppText style={[s.chipText,{color:accent}]}>TEST</AppText></TouchableOpacity></View>)}<View style={s.setting}><AppText style={s.settingTitle}>Sound</AppText><Switch value={notifySound} onValueChange={updateNotifySound} trackColor={{true:accent}}/></View><View style={s.setting}><AppText style={s.settingTitle}>Vibration</AppText><Switch value={notifyVibration} onValueChange={updateNotifyVibration} trackColor={{true:accent}}/></View><AppText style={s.settingDesc}>Each type has its own Android notification channel. You can customize its tone in Android notification settings.</AppText></View>}<View style={s.setting}><View style={{flex:1,paddingRight:12}}><AppText style={s.settingTitle}>{t.finger}</AppText><AppText style={s.settingDesc}>Biometric support is not connected yet</AppText></View><Switch value={finger} onValueChange={toggleFingerprint} trackColor={{true:accent}}/></View><AppText style={s.settingDesc}>{finger?'Biometric lock enabled. Vgrow will request device authentication when opened.':'Enable secure device fingerprint/biometric authentication for Vgrow.'}</AppText></Card>
 <Card title="FYERS AUTHORIZATION">
  <AppText style={s.settingDesc}>Authorize each FYERS service separately. After returning to Vgrow, open Settings to refresh the status. Read-only access only; order execution remains disabled.</AppText>
  <View style={[s.setting,{marginTop:8}]}><View style={{flex:1,paddingRight:10}}><AppText style={s.settingTitle}>MAIN BACKEND</AppText><AppText style={[s.settingDesc,{color:fyersAuthStatus.main==='authorized'?'#20C779':fyersAuthStatus.main==='unavailable'?'#F4B942':muted}]}>{fyersAuthStatus.main==='authorized'?'AUTHORIZED':fyersAuthStatus.main==='unauthorized'?'NOT AUTHORIZED':fyersAuthStatus.main==='not_configured'?'NOT CONFIGURED':fyersAuthStatus.main==='unavailable'?'STATUS UNAVAILABLE':'CHECKING STATUS'}</AppText></View><TouchableOpacity onPress={()=>openFyersAuthorization('https://fyers-smart-ai-1.onrender.com/fyers/login','Main Backend')} style={[s.chip,{borderColor:accent,backgroundColor:accent+'18'}]}><AppText style={[s.chipText,{color:accent}]}>AUTHORIZE</AppText></TouchableOpacity></View>
  <View style={[s.setting,{marginTop:5}]}><View style={{flex:1,paddingRight:10}}><AppText style={s.settingTitle}>OPTION CHAIN SERVICE</AppText><AppText style={[s.settingDesc,{color:fyersAuthStatus.option==='authorized'?'#20C779':fyersAuthStatus.option==='unavailable'?'#F4B942':muted}]}>{fyersAuthStatus.option==='authorized'?'AUTHORIZED':fyersAuthStatus.option==='unauthorized'?'NOT AUTHORIZED':fyersAuthStatus.option==='not_configured'?'NOT CONFIGURED':fyersAuthStatus.option==='unavailable'?'STATUS UNAVAILABLE':'CHECKING STATUS'}</AppText></View><TouchableOpacity onPress={()=>openFyersAuthorization('https://vgrow-option-chain.onrender.com/fyers/login','Option Chain')} style={[s.chip,{borderColor:accent,backgroundColor:accent+'18'}]}><AppText style={[s.chipText,{color:accent}]}>AUTHORIZE</AppText></TouchableOpacity></View>
  <TouchableOpacity onPress={refreshFyersAuthorization} style={{borderWidth:1,borderColor:accent,borderRadius:9,paddingVertical:10,alignItems:'center',marginTop:10}}><AppText style={{color:accent,fontWeight:'900',fontSize:12}}>REFRESH AUTHORIZATION STATUS</AppText></TouchableOpacity>
  <AppText style={s.settingDesc}>If a service reports unavailable, its status endpoint could not be reached. This does not change your live market connection.</AppText>
 </Card>
 <Card title="BROKER & DATA"><Row label="Broker" value="FYERS"/><Row label="Market data" value="Pending connection"/><Row label="Application mode" value="READ ONLY"/><Row label="Order execution" value="DISABLED"/></Card>
 </>;
 if(appLocked)return <SafeAreaView style={[s.root,{justifyContent:'center',alignItems:'center',padding:28}]}><StatusBar backgroundColor={bg} barStyle={light?'dark-content':'light-content'} translucent={false}/><Image source={require('./assets/WhatsApp Image 2026-11-22 at 9.10.43 PM.jpeg')} style={{width:88,height:88,resizeMode:'contain',marginBottom:18}}/><AppText style={[s.logo,{marginBottom:8}]}>Vgrow Locked</AppText><AppText style={[s.muted,{textAlign:'center',marginBottom:22}]}>Authenticate to open your app</AppText><TouchableOpacity onPress={async()=>{const result=await LocalAuthentication.authenticateAsync({promptMessage:'Unlock Vgrow',cancelLabel:'Cancel',disableDeviceFallback:false});if(result.success)setAppLocked(false);}} style={{backgroundColor:accent,paddingHorizontal:28,paddingVertical:13,borderRadius:14}}><AppText style={{color:'#06120B',fontWeight:'900'}}>UNLOCK WITH BIOMETRICS</AppText></TouchableOpacity></SafeAreaView>;
 return <SafeAreaView style={s.root}><StatusBar backgroundColor={bg} barStyle={light?'dark-content':'light-content'} translucent={false}/><View style={s.header}><View style={s.logoRow}><Image source={require('./assets/WhatsApp Image 2026-11-22 at 9.10.43 PM.jpeg')} style={s.logoImage}/><View><AppText style={s.logo}>Vgrow</AppText><AppText style={s.muted}>SMART MARKET INTELLIGENCE</AppText></View></View><View style={{alignItems:'flex-end',flexShrink:0,minWidth:112,paddingLeft:6}}><AppText style={[s.accent,{fontSize:14,fontWeight:'900'}]}>{time.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:true})}</AppText><AppText style={[s.muted,{fontSize:12,fontWeight:'700'}]}>{time.toLocaleDateString([], {day:'2-digit',month:'short',year:'numeric'})}</AppText></View></View><Image pointerEvents="none" source={require('./assets/WhatsApp Image 2026-11-22 at 9.10.43 PM.jpeg')} style={{position:'absolute',width:280,height:280,resizeMode:'contain',opacity:0.055,alignSelf:'center',top:'34%'}}/><Animated.View {...swipeResponder.panHandlers} style={{flex:1,transform:[{translateX:swipeX}]}}><ScrollView style={{flex:1}} contentContainerStyle={s.body} showsVerticalScrollIndicator={false} removeClippedSubviews={page!=='options'}><AppText style={s.pageTitle}>{labels[pages.indexOf(page)]||page.toUpperCase()}</AppText><AppText style={s.pageSub}>INDIAN MARKETS  •  READ-ONLY ANALYSIS</AppText><View style={[s.box,{padding:10,marginBottom:12}]}>
 <TextInput value={featureSearch} onChangeText={setFeatureSearch} placeholder="Search features & indicators (e.g. RSI, MACD, PCR)" placeholderTextColor={muted} autoCorrect={false} style={{color:fg,fontFamily:FONT_FAMILY_MAP[selectedFont]||'sans-serif',fontSize:14*fontScale,paddingVertical:9,paddingHorizontal:11,borderWidth:1,borderColor:accent+'66',borderRadius:10}}/>
 {searchMatches.length>0?<View style={{marginTop:7}}>{searchMatches.map(([key,item])=><TouchableOpacity key={key} onPress={()=>showInfo(key)} style={{paddingVertical:9,borderBottomWidth:1,borderBottomColor:'#77847725'}}><AppText style={{color:fg,fontSize:12,fontWeight:'800'}}>{item[0]}</AppText><AppText numberOfLines={1} style={s.settingDesc}>{item[1]}</AppText></TouchableOpacity>)}</View>:featureSearch.trim()?<AppText style={s.settingDesc}>No matching feature or indicator found.</AppText>:null}
 </View><View style={[s.box,{paddingVertical:11,marginBottom:12}]}><View style={s.split}><AppText style={s.boxTitle}>GLOBAL SELECTED INDEX</AppText><AppText style={s.accent}>{selectedIndex}</AppText></View><View style={s.wrap}>{['NIFTY','BANKNIFTY','FINNIFTY','SENSEX'].map(x=><TouchableOpacity key={x} onPress={()=>{setSelectedIndex(x);setMarketAnalysis(null);setOptionChain(null);setCentralDecision(null);setSmartScalpDecision(null);setSmartScalpTimeframes(null);setScalpStrike(null);setAnalysisStatus('loading');setOptionChainStatus('loading');}} style={[s.chip,{borderColor:selectedIndex===x?accent:'#77847766',backgroundColor:selectedIndex===x?accent+'20':'transparent'}]}><AppText style={[s.chipText,{color:selectedIndex===x?accent:fg}]}>{x}{selectedIndex===x?' ✓':''}</AppText></TouchableOpacity>)}</View></View>{content}<AppText style={s.footer}>{t.ro}</AppText></ScrollView></Animated.View><View style={s.navSafe}><View style={s.nav}>{pages.map((x,i)=><TouchableOpacity key={x} style={s.navItem} onPress={()=>setPage(x)}><AppText style={{fontSize:15,color:page===x?accent:muted}}>{['🏠','📈','✨','⭐','⚙️'][i]}</AppText><AppText style={[s.navText,{color:page===x?accent:muted,marginTop:4}]}>{labels[i]}</AppText><View style={[s.navDot,{backgroundColor:page===x?accent:'transparent'}]}/></TouchableOpacity>)}</View></View></SafeAreaView>;
}