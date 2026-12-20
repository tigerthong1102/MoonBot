using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using System.Diagnostics;
static class Probe {
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
  static extern int GetPackageFullName(IntPtr process,ref int length,StringBuilder name);
  [STAThread] static int Main(string[] args) {
    if(Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true")return 3;
    var buffer=new StringBuilder(512);
    int length=512;
    int result=GetPackageFullName(Process.GetProcessById(int.Parse(args[0])).Handle,ref length,buffer);
    Console.WriteLine("Electron package identity: "+result+" "+buffer);
    using(var f=new Form {Text=args[1],Width=400,Height=220,TopMost=true}){
      var input=new TextBox {AccessibleName="Trial input",Width=300,Left=20,Top=15};
      var submit=new Button {Text="Check entry",AccessibleName="Check entry",Left=20,Top=75,Width=160};
      submit.Click+=delegate { f.Text=args[1]+" clicked "+input.Text; };
      f.KeyPreview=true;
      f.KeyDown+=delegate(object sender,KeyEventArgs e) {
        if(e.KeyCode==Keys.F6)f.Text=args[1]+" key F6";
      };
      f.Controls.Add(input);
      f.Controls.Add(submit);
      f.Shown+=delegate { f.Activate();input.Focus(); };
      using(var timer=new Timer {Interval=35000}){
        timer.Tick+=delegate {f.Close();};
        timer.Start();
        Application.Run(f);
      }
    }
    return 0;
  }
}
