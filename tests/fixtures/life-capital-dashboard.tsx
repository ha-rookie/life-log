import {createRoot} from "react-dom/client";
import {LifeCapitalDashboard} from "../../src/client/LifeCapitalDashboard";
import {allocateLifeCapital,type MonthSlot} from "../../src/shared/life-capital-analysis";
import "../../src/client/styles.css";
const rows:MonthSlot[]=[
 {source:"attendance",month:"2026-11",revision:1,sourceRevision:1,metrics:[{metric:"work_minutes",unit:"minutes",coverage:"complete",value:9600},{metric:"overtime_minutes",unit:"minutes",coverage:"unknown",value:null}]},
 {source:"golf",month:"2026-11",revision:1,sourceRevision:1,metrics:[{metric:"rounds",unit:"count",coverage:"complete",value:0}]},
 {source:"household",month:"2026-11",revision:1,sourceRevision:1,metrics:[{metric:"outflow_yen",unit:"yen",coverage:"partial",value:1000}]},
 {source:"attendance",month:"2026-01",revision:1,sourceRevision:1,metrics:[{metric:"work_minutes",unit:"minutes",coverage:"complete",value:6000},{metric:"overtime_minutes",unit:"minutes",coverage:"complete",value:0}]}
];
const alloc=allocateLifeCapital({unit:"minutes",total:9600,complete:true,rows:[{key:"synthetic-work",primary:"work",value:9600,tags:["foundation"],ruleVersion:"v1",evidence:"confirmed"}]});
createRoot(document.getElementById("root")!).render(<main className="container"><div className="page-heading"><span className="eyebrow">INSIGHTS</span><h1>変化を分析する</h1></div><LifeCapitalDashboard asOf="2026-12" years={{2026:rows}} allocation={{"2026-11":[alloc]}}/></main>);
