import {createRoot} from "react-dom/client";
import {useState} from "react";
import type {VerifiedPanelState,VerifiedPeriod} from "../../src/shared/life-capital-verified-model";
import {LifeCapitalDashboard,VerifiedLifeCapitalPanel} from "../../src/client/LifeCapitalDashboard";
import {allocateLifeCapital,type MonthSlot} from "../../src/shared/life-capital-analysis";
import "../../src/client/styles.css";
const rows:MonthSlot[]=[
 {source:"attendance",month:"2026-11",revision:1,sourceRevision:1,metrics:[{metric:"work_minutes",unit:"minutes",coverage:"complete",value:9600},{metric:"overtime_minutes",unit:"minutes",coverage:"unknown",value:null}]},
 {source:"golf",month:"2026-11",revision:1,sourceRevision:1,metrics:[{metric:"rounds",unit:"count",coverage:"complete",value:0}]},
 {source:"household",month:"2026-11",revision:1,sourceRevision:1,metrics:[{metric:"outflow_yen",unit:"yen",coverage:"partial",value:1000}]},
 {source:"attendance",month:"2026-01",revision:1,sourceRevision:1,metrics:[{metric:"work_minutes",unit:"minutes",coverage:"complete",value:6000},{metric:"overtime_minutes",unit:"minutes",coverage:"complete",value:0}]}
];
const alloc=allocateLifeCapital({unit:"minutes",total:9600,complete:true,rows:[{key:"synthetic-work",primary:"work",value:9600,tags:["foundation"],ruleVersion:"v1",evidence:"confirmed"}]});

const model:VerifiedPeriod={asOf:"2026-12",year:2026,slots:rows.map(r=>({...r,state:"verified" as const,sourceAsOf:"2026-12-02T00:00:00.000Z",definitions:Object.fromEntries(r.metrics.map(m=>[m.metric,{id:"v1",...(m.metric==="overtime_minutes"?{regime:"ordinary"}:{})}])),allocation:r.source==="attendance"&&r.month==="2026-11"?alloc:null})),evidence:{queryCount:1,selectedRows:rows.length,provenanceBytes:0}};
function Fixture(){
 const [state,setState]=useState<VerifiedPanelState>({kind:"ready",model});
 return <main className="container"><div className="page-heading"><span className="eyebrow">INSIGHTS</span><h1>変化を分析する</h1></div><LifeCapitalDashboard asOf="2026-12" years={{2026:rows}} allocation={{"2026-11":[alloc]}}/>
 <label>検証状態 <select aria-label="検証状態" value={state.kind} onChange={e=>{const kind=e.target.value;if(kind==="ready")setState({kind,model});else if(kind==="loading"||kind==="error"||kind==="stale"||kind==="unavailable")setState({kind});else setState({kind:"ready",model:{...model,slots:[],evidence:{queryCount:1,selectedRows:0,provenanceBytes:0}}})}}><option value="ready">ready</option><option value="empty">empty</option><option value="loading">loading</option><option value="error">error</option><option value="stale">stale</option><option value="unavailable">unavailable</option></select></label>
 <VerifiedLifeCapitalPanel state={state}/></main>
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
