import {declarationRuns} from '@/lib/declaration-format';

export default function DeclarationText({value}: {value: string}) {
  return <span style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>{declarationRuns(value).map((run, index) =>
    run.bold ? <strong key={index}>{run.italic ? <em>{run.text}</em> : run.text}</strong> :
      run.italic ? <em key={index}>{run.text}</em> : <span key={index}>{run.text}</span>
  )}</span>;
}
