import {Component,EventEmitter,Input,Output} from '@angular/core';
import {CommonModule} from '@angular/common';
import {FormsModule} from '@angular/forms';
import {SessionEditorRow,updateSessionEnd,updateSessionStart} from '../feature/session-schedule';
export type EditableSessionRow=SessionEditorRow & {startLocked?:boolean;endLocked?:boolean};
@Component({selector:'app-session-date-fields',standalone:true,imports:[CommonModule,FormsModule],templateUrl:'./session-date-fields.component.html',styleUrls:['./session-date-fields.component.css']})
export class SessionDateFieldsComponent {
  @Input() sessions:EditableSessionRow[]=[];
  @Input() saving=false;
  @Input() noTimer=false;
  @Input() lockPast=false;
  @Input() revertibleIds: number[]=[];
  @Output() revertSession=new EventEmitter<EditableSessionRow>();
  isPast(row: EditableSessionRow): boolean {
    return this.lockPast && (row.state==='Decided' || row.state==='Awaiting results');
  }
  updateStart(index:number,value:string):void { updateSessionStart(this.sessions,index,value); }
  updateEnd(index:number,value:string):void { updateSessionEnd(this.sessions,index,value); }
}
